// GeM bids added by hand: the operator downloads bid PDFs from GeM in their
// own browser and adds them here. Since early Dec 2026 GeM's website refuses
// TenderAssist's own requests, so this is the way GeM bids reach the app.
// Each PDF becomes a bid and is judged by the same rules as a searched one:
// being added by hand never keeps a bid by itself.

import type { JobRepository } from '../persistence/repositories/jobRepository.js';
import type { TenderRepository, TenderRow } from '../persistence/repositories/tenderRepository.js';
import type { ClassificationRepository } from '../persistence/repositories/classificationRepository.js';
import type { JobStateMachine } from '../state/jobStateMachine.js';
import { chosenOrganisationOf, type RunConfiguration } from '../config/runConfiguration.js';
import type { AuthJobUpdate } from '../orchestration/authJobRunner.js';
import type { RunQuestionAnswer } from '../orchestration/runQuestion.js';
import { evaluateExcludedScope, evaluateIntentKeywords } from '../classification/intentGates.js';
import { unsureReason } from '../orchestration/classificationPhaseRunner.js';
import { isCancellationRequested, markJobCancelled, USER_CANCELLED_REASON } from '../orchestration/jobCancellation.js';
import { bidDocumentUrl, categoryOf, istIso, portalStyleDate, type GemBid } from './gemBid.js';
import { GemRequestError } from './gemClient.js';
import { bidSpecificText, factsFromBidText, readPdf as readPdfFile, type PdfContent } from './gemBidDocument.js';
import { gemIntent, inChosenCategory, isOwnCategory, readGemBidDetails } from './gemRunner.js';

const CLASSIFIER_VERSION = 'gem-bid-pdf-v1';

/** The PDF text without the Hindi, on one line. */
const english = (text: string) => text.replace(/[^\x20-\x7E\n]+/g, ' ').replace(/\s+/g, ' ').trim();

/** "07-10-2026 12:00:00" → "2026-10-07T12:00:00". */
function wallClock(raw: string | null | undefined): string | null {
  const match = /^(\d{2})-(\d{2})-(\d{4})(?: (\d{2}:\d{2}:\d{2}))?/.exec(raw ?? '');
  return match ? `${match[3]}-${match[2]}-${match[1]}T${match[4] ?? '00:00:00'}` : null;
}

const meaningful = (value: string | null | undefined): string | null => {
  const clean = value?.replace(/\s+/g, ' ').trim() ?? '';
  return clean && !/^(?:na|n\/a|nil|null|-+|\*+)$/i.test(clean) ? clean : null;
};

/**
 * A bid as its own PDF describes it. GeM's internal id (needed for its links)
 * is read from the attachment links ("…/biddoc/bid-10126045/…"); without one,
 * the bid number stands in. Null when the file is not a GeM bid or RA PDF.
 */
export function bidFromPdf(content: PdfContent): GemBid | null {
  const flat = english(content.text);
  const numbered = /\b(Bid|RA) Number\s*:?\s*(GEM\/\d{4}\/[BR]\/\d+)/i.exec(flat);
  const bidNumber = numbered?.[2] ?? /\bGEM\/\d{4}\/[BR]\/\d+/.exec(flat)?.[0];
  if (!bidNumber) return null;
  const ra = /\/R\//.test(bidNumber);
  const facts = factsFromBidText(content.text);
  const internal = content.links.map((link) => /\/bid-(\d+)\//.exec(link)?.[1]).find(Boolean);
  const dated = /\bDated\s*:?\s*(\d{2}-\d{2}-\d{4})/i.exec(flat)?.[1];
  const raStart = /RA Start Date\/Time\s*(\d{2}-\d{2}-\d{4} \d{2}:\d{2}:\d{2})/i.exec(flat)?.[1];
  const itemName = meaningful(facts.itemCategory) ?? (ra ? 'Reverse auction' : 'GeM bid');
  const parentBidNumber = ra ? /Bid document of\s*(GEM\/\d{4}\/B\/\d+)/i.exec(flat)?.[1] ?? null : null;
  return {
    // An RA's attachment links name the bid it came from, not the RA itself.
    id: !ra && internal ? internal : bidNumber.replace(/\//g, '-'),
    bidNumber,
    kind: ra ? 'RA' : 'BID',
    title: itemName.length > 300 ? `${itemName.slice(0, 297).trimEnd()}…` : itemName,
    itemName,
    category: categoryOf(itemName),
    categoryCode: null,
    ministry: meaningful(facts.ministry),
    department: meaningful(facts.department),
    createdBy: null,
    startsAt: wallClock(raStart ?? dated),
    endsAt: wallClock(facts.bidEndsAt),
    quantity: facts.totalQuantity ? Number(facts.totalQuantity.replace(/,/g, '')) || null : null,
    parentBidNumber,
    parentBidId: ra && internal ? internal : null,
    cancelled: false,
    highValue: false,
    rateContract: false,
    globalTender: false,
  };
}

/** The file name a copy of a GeM bid document is kept under, or null for any other link. */
export function localCopyName(url: string): string | null {
  const match = /^https:\/\/bidplus\.gem\.gov\.in\/(showbidDocument|showradocumentPdf|showdirectradocumentPdf)\/([A-Za-z0-9-]{1,40})$/.exec(url);
  return match ? `${match[1]}-${match[2]}.pdf` : null;
}

export interface GemImportFile {
  fileName: string;
  data: Uint8Array;
}

export interface GemImportDeps {
  jobs: JobRepository;
  jobMachine: JobStateMachine;
  tenders: TenderRepository;
  classifications: ClassificationRepository;
  /** GeM's code for each category name (lower-case names); bids from a PDF carry no code, so names decide. */
  categoryCodes?: ReadonlyMap<string, string>;
  /** Keeps a copy of a bid PDF, so its files can be saved later without GeM. */
  saveCopy: (url: string, data: Uint8Array) => void;
  /** A kept copy of a GeM document, or null. */
  readCopy: (url: string) => Uint8Array | null;
  readPdf?: (data: Uint8Array) => Promise<PdfContent>;
  askOperator?: (tender: TenderRow, reason: string, documentUrl: string) => Promise<RunQuestionAnswer | null>;
  signal?: AbortSignal;
}

export async function runGemImport(
  deps: GemImportDeps,
  jobId: string,
  config: RunConfiguration,
  files: readonly GemImportFile[],
  onUpdate: (update: AuthJobUpdate) => void,
): Promise<AuthJobUpdate> {
  const { jobs, jobMachine, tenders, classifications } = deps;
  const readPdf = deps.readPdf ?? readPdfFile;
  let phase: AuthJobUpdate['phase'] = 'SEARCH';
  let statusMessage = `Reading ${files.length} GeM bid ${files.length === 1 ? 'PDF' : 'PDFs'}.`;
  const snapshot = (outcome?: 'SUCCESS' | 'ABORTED', abortReason?: string): AuthJobUpdate => ({
    jobId, authSessionId: '', authState: 'NOT_STARTED', jobState: jobs.getById(jobId)!.state, phase, statusMessage, outcome, abortReason,
  });
  const emit = () => onUpdate(snapshot());
  const cancelled = (): AuthJobUpdate => {
    markJobCancelled(jobs, jobMachine, jobId);
    const final = snapshot('ABORTED', USER_CANCELLED_REASON);
    onUpdate(final);
    return final;
  };

  if (isCancellationRequested(deps.signal)) return cancelled();
  jobMachine.transition(jobId, 'SEARCHING', 'GeM bid PDFs added by hand');
  emit();

  // Read every file first: a file that is not a GeM bid is reported, not guessed at.
  const bids: Array<{ bid: GemBid; content: PdfContent; data: Uint8Array }> = [];
  const notBids: string[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    if (isCancellationRequested(deps.signal)) return cancelled();
    let content: PdfContent | null = null;
    try { content = await readPdf(file.data); } catch { content = null; }
    const bid = content ? bidFromPdf(content) : null;
    if (!content || !bid) { notBids.push(file.fileName); continue; }
    if (seen.has(bid.bidNumber)) continue;
    seen.add(bid.bidNumber);
    bids.push({ bid, content, data: file.data });
  }
  // An RA's PDF names no item category: it takes the work from its bid's PDF when that was added too.
  for (const entry of bids) {
    const parent = entry.bid.kind === 'RA' ? bids.find((other) => other.bid.bidNumber === entry.bid.parentBidNumber)?.bid : undefined;
    if (parent) {
      entry.bid = { ...entry.bid, title: parent.title, itemName: parent.itemName, category: parent.category,
        ministry: entry.bid.ministry ?? parent.ministry, department: entry.bid.department ?? parent.department, parentBidId: parent.id };
    }
  }
  if (bids.length === 0) {
    jobMachine.transition(jobId, 'FAILED_MANUAL', 'no GeM bid in the added files');
    const final = snapshot('ABORTED', `None of the added files is a GeM bid document (${notBids.join(', ')}). On GeM, open a bid and download its bid document (the PDF with “Bid Details”), then add that file.`);
    onUpdate(final);
    return final;
  }
  jobMachine.transition(jobId, 'CLASSIFYING', `${bids.length} GeM bid PDFs read`);
  phase = 'CLASSIFICATION';

  const gate = (tenderId: string, gateName: 'G1' | 'G2' | 'G3' | 'G4', result: 'PASS' | 'REJECT' | 'UNCERTAIN', reasonCode: string, evidence: unknown) =>
    classifications.saveGate({ tenderId, gate: gateName, result, reasonCode, evidence, classifierVersion: CLASSIFIER_VERSION });
  const organisationOf = (bid: GemBid) => chosenOrganisationOf([bid.ministry, bid.department], config.organisations);
  const leftOutFiles: string[] = [];

  for (let index = 0; index < bids.length; index += 1) {
    if (isCancellationRequested(deps.signal)) return cancelled();
    const { bid, content, data } = bids[index];
    const documentUrl = bidDocumentUrl(bid);
    deps.saveCopy(documentUrl, data);
    const tender = tenders.upsert({
      jobId,
      tenderRef: bid.bidNumber,
      tenderPortalId: bid.id,
      title: bid.title,
      organisationChain: [bid.ministry, bid.department].filter(Boolean).join('||') || null,
      department: bid.department,
      stateName: null,
      publishedDate: istIso(bid.startsAt),
      closingDate: portalStyleDate(bid.endsAt),
      openingDate: null,
      productCategory: bid.category,
      valueInRupees: '',
    });

    // The PDF is in hand, and GeM refuses TenderAssist: only files kept here are listed for saving.
    const leftOut: string[] = [];
    await readGemBidDetails({
      client: {
        fetchFile: async (url) => {
          const copy = url === documentUrl ? data : deps.readCopy(url);
          if (!copy) throw new GemRequestError('GeM is not answering TenderAssist, so this file was not downloaded.');
          return { finalUrl: url, contentType: 'application/pdf', body: Buffer.from(copy) };
        },
      },
      tenders,
      readPdf,
      keepLink: (link) => {
        const kept = link.url === documentUrl || deps.readCopy(link.url) !== null;
        if (!kept) leftOut.push(link.fileName);
        return kept;
      },
    }, tender.id, bid);
    if (leftOut.length > 0) leftOutFiles.push(`${bid.bidNumber}: ${leftOut.join(', ')}`);

    gate(tender.id, 'G1', 'PASS', 'ADDED_FROM_PDF', { searchDate: config.searchDate, startedAt: bid.startsAt, endsAt: bid.endsAt });
    const matched = config.productCategories.filter((chosen) => inChosenCategory(bid, chosen, deps.categoryCodes));
    const organisation = matched.length > 0 ? null : organisationOf(bid);
    const inCategory = matched.length > 0 || organisation !== null;
    gate(tender.id, 'G2', inCategory ? 'PASS' : 'REJECT', matched.length > 0 ? 'PRODUCT_CATEGORY_MATCH' : organisation ? 'ORGANISATION_MATCH' : 'PRODUCT_CATEGORY_MISMATCH',
      { actual: [bid.category], actualCode: null, configured: config.productCategories, matched, ...(organisation ? { organisation } : {}) });
    const excluded = evaluateExcludedScope(`${bid.title} ${bid.itemName}`, config.excludedKeywords);
    gate(tender.id, 'G4', excluded.result, excluded.reasonCode, { stage: 'TITLE', matchedExcludedKeywords: excluded.matchedTerms });

    const { title: titleIntent, intent } = gemIntent(bid, bidSpecificText(content.text), config.keywords);
    const ownCategory = isOwnCategory(bid, config.productCategories, deps.categoryCodes);
    if (!inCategory || excluded.result !== 'PASS') {
      // The same as a searched bid outside your categories: only its title counts.
      const title = evaluateIntentKeywords(bid.title, config.keywords, { wholePhrase: true });
      gate(tender.id, 'G3', title.result, title.reasonCode, { stage: 'TITLE', matchedKeywords: title.matchedTerms });
    } else if (ownCategory) {
      gate(tender.id, 'G3', 'PASS', 'CHOSEN_CATEGORY', { matchedKeywords: intent.matchedTerms, category: bid.category });
    } else {
      gate(tender.id, 'G3', intent.result, intent.reasonCode, { matchedKeywords: intent.matchedTerms, configuredKeywords: config.keywords });
    }
    const decided = classifications.getFinalForTender(tender.id);
    statusMessage = `Read bid ${index + 1} of ${bids.length}: ${bid.bidNumber}, ${bid.title}. ${decided === 'KEEP' ? 'Kept' : decided === 'REJECT' ? 'Rejected by your rules' : 'Unsure'}.`;
    emit();

    if (deps.askOperator && inCategory && excluded.result === 'PASS') {
      const reason = unsureReason(decided, ownCategory ? { result: 'PASS', reasonCode: 'CHOSEN_CATEGORY', matchedTerms: [] } : titleIntent, intent.matchedTerms);
      if (reason) {
        const answer = await deps.askOperator(tenders.getById(tender.id) ?? tender, reason, documentUrl);
        if (isCancellationRequested(deps.signal)) return cancelled();
        if (answer === null && classifications.getFinalForTender(tender.id) === 'KEEP') {
          gate(tender.id, 'G3', 'UNCERTAIN', 'INTENT_ONLY_IN_DETAILS', { matchedKeywords: intent.matchedTerms, configuredKeywords: config.keywords, unanswered: true });
        }
      }
    }
  }

  if (isCancellationRequested(deps.signal)) return cancelled();
  jobMachine.transition(jobId, 'SHORTLISTED', `GeM bid PDFs decided: ${bids.length}`);
  const kept = bids.filter(({ bid }) => {
    const row = tenders.listForJob(jobId).find((tender) => tender.tender_ref === bid.bidNumber);
    return row && classifications.getFinalForTender(row.id) === 'KEEP';
  }).length;
  statusMessage = `${bids.length} GeM ${bids.length === 1 ? 'bid' : 'bids'} added from PDFs; ${kept} kept by your rules.`;
  if (notBids.length > 0) statusMessage += ` Not a GeM bid document, so left out: ${notBids.join(', ')}.`;
  if (leftOutFiles.length > 0) statusMessage += ` The buyer’s attachments are not saved (GeM is not answering TenderAssist); download them from GeM if you bid: ${leftOutFiles.join('; ')}.`;
  const final = snapshot('SUCCESS');
  onUpdate(final);
  return final;
}
