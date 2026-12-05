import { beforeEach, describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { runMigrations } from '../../src/persistence/migrate.js';
import { JobRepository } from '../../src/persistence/repositories/jobRepository.js';
import { StateTransitionRepository } from '../../src/persistence/repositories/stateTransitionRepository.js';
import { TenderRepository } from '../../src/persistence/repositories/tenderRepository.js';
import { ClassificationRepository } from '../../src/persistence/repositories/classificationRepository.js';
import { RunConfigurationRepository } from '../../src/persistence/repositories/runConfigurationRepository.js';
import { JobStateMachine } from '../../src/state/jobStateMachine.js';
import { bidFromPdf, localCopyName, runGemImport, type GemImportDeps } from '../../src/gem/gemBidImport.js';
import type { RunConfiguration } from '../../src/config/runConfiguration.js';
import type { PdfContent } from '../../src/gem/gemBidDocument.js';
import { BID_TEXT } from './bidTextFixture.js';

// The fixture starts at "Bid Details"; a real PDF's first lines carry the number and date (as pdf.js reads GEM/2026/B/7935030).
const HEADER = 'बोली क्रमांक /Bid Number: GEM/2026/B/7993226 < /Dated: 22-09-2026 \n';
const ATTACHMENT = 'https://bidplus.gem.gov.in/resources/upload_nas/SepQ326/bidding/biddoc/bid-9846120/1789541628.pdf';
const BID: PdfContent = { text: HEADER + BID_TEXT, links: ['https://bidplus.gem.gov.in/bidding/downloadOmppdfile/', ATTACHMENT] };
const RA: PdfContent = {
  text: 'RA Number: GEM/2026/R/765092 Dated: 04-11-2026 RA Document RA Details RA Start Date/Time 05-11-2026 17:00:00 RA End Date/Time 06-11-2026 17:00:00 '
    + 'Ministry/State Name Ministry Of Defence ... Please refer to Bid document of GEM/2026/B/7935030 for technical specification',
  links: ['https://bidplus.gem.gov.in/resources/upload_nas/AugQ326/bidding/biddoc/bid-9776084/1787121774.pdf'],
};

describe('a GeM bid read from its PDF', () => {
  it('takes the number, dates, buyer and category from the bid document, and GeM’s id from its attachment links', () => {
    const bid = bidFromPdf(BID)!;
    expect(bid).toMatchObject({
      id: '9846120',
      bidNumber: 'GEM/2026/B/7993226',
      kind: 'BID',
      category: 'Facility Management Services',
      ministry: 'Gujarat',
      department: 'Labour And Employment Department Gujarat',
      startsAt: '2026-09-22T00:00:00',
      endsAt: '2026-10-07T12:00:00',
    });
    expect(bid.title).toMatch(/^Facility Management Services - LumpSum Based/);
  });

  it('reads a reverse auction as one, with the bid it came from', () => {
    const bid = bidFromPdf(RA)!;
    expect(bid).toMatchObject({ bidNumber: 'GEM/2026/R/765092', kind: 'RA', id: 'GEM-2026-R-765092', parentBidNumber: 'GEM/2026/B/7935030', parentBidId: '9776084', startsAt: '2026-11-05T17:00:00', endsAt: '2026-11-06T17:00:00' });
  });

  it('is not a bid when the file has no GeM bid number', () => {
    expect(bidFromPdf({ text: 'Invoice No 1234 dated 01-12-2026', links: [] })).toBeNull();
  });

  it('keeps copies only of GeM bid document links', () => {
    expect(localCopyName('https://bidplus.gem.gov.in/showbidDocument/9846120')).toBe('showbidDocument-9846120.pdf');
    expect(localCopyName('https://bidplus.gem.gov.in/showradocumentPdf/GEM-2026-R-765092')).toBe('showradocumentPdf-GEM-2026-R-765092.pdf');
    expect(localCopyName(ATTACHMENT)).toBeNull();
    expect(localCopyName('https://bidplus.gem.gov.in/showbidDocument/../../x')).toBeNull();
  });
});

describe('GeM bids added from PDFs', () => {
  let db: DatabaseSync;
  let jobs: JobRepository;
  let jobMachine: JobStateMachine;
  let tenders: TenderRepository;
  let classifications: ClassificationRepository;
  let jobId: string;
  let copies: Map<string, Uint8Array>;

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    runMigrations(db, join(process.cwd(), 'src', 'persistence', 'migrations'));
    jobs = new JobRepository(db);
    jobMachine = new JobStateMachine(db, jobs, new StateTransitionRepository(db));
    tenders = new TenderRepository(db);
    classifications = new ClassificationRepository(db);
    jobId = jobs.create().id;
    for (const state of ['AUTH_REQUIRED', 'AUTH_PENDING', 'AUTHENTICATED'] as const) jobMachine.transition(jobId, state, 'test setup');
    copies = new Map();
  });

  const files = { bid: new Uint8Array([1]), ra: new Uint8Array([2]), other: new Uint8Array([3]) };
  const deps = (extra: Partial<GemImportDeps> = {}): GemImportDeps => ({
    jobs, jobMachine, tenders, classifications,
    saveCopy: (url, data) => copies.set(url, data),
    readCopy: (url) => copies.get(url) ?? null,
    readPdf: async (data) => data[0] === 1 ? BID : data[0] === 2 ? RA : { text: 'A letter', links: [] },
    ...extra,
  });
  const config = (productCategories: string[]): RunConfiguration => ({ searchDate: '2026-12-05', portalId: 'gem', productCategories, keywords: ['housekeeping'], excludedKeywords: [] });
  const verdict = (ref: string) => classifications.getFinalForTender(tenders.findByJobAndRef(jobId, ref)!.id);

  it('judges each bid by the usual rules: kept in a chosen category, rejected outside it', async () => {
    const result = await runGemImport(deps(), jobId, config(['Facility Management Services']), [
      { fileName: 'GeM-Bidding-1.pdf', data: files.bid },
      { fileName: 'GeM-RA.pdf', data: files.ra },
      { fileName: 'letter.pdf', data: files.other },
    ], () => {});
    expect(result.outcome).toBe('SUCCESS');
    expect(verdict('GEM/2026/B/7993226')).toBe('KEEP');
    // Added by hand is no reason to keep: the RA is not in a chosen category and its title has no intent word.
    expect(verdict('GEM/2026/R/765092')).toBe('REJECT');
    expect(jobs.getById(jobId)!.state).toBe('SHORTLISTED');
    expect(result.statusMessage).toContain('Not a GeM bid document, so left out: letter.pdf');
  });

  it('gives a reverse auction its bid’s work when both PDFs are added', async () => {
    const parentOfRa: PdfContent = { ...BID, text: BID.text.replace('GEM/2026/B/7993226', 'GEM/2026/B/7935030') };
    await runGemImport(deps({ readPdf: async (data) => data[0] === 1 ? parentOfRa : RA }), jobId, config(['Facility Management Services']), [
      { fileName: 'ra.pdf', data: files.ra },
      { fileName: 'bid.pdf', data: files.bid },
    ], () => {});
    expect(tenders.findByJobAndRef(jobId, 'GEM/2026/R/765092')!.product_category).toBe('Facility Management Services');
    expect(verdict('GEM/2026/R/765092')).toBe('KEEP');
  });

  it('saves the bid PDF from its copy and names the attachments GeM would not send', async () => {
    await runGemImport(deps(), jobId, config(['Facility Management Services']), [{ fileName: 'b.pdf', data: files.bid }], () => {});
    const tender = tenders.findByJobAndRef(jobId, 'GEM/2026/B/7993226')!;
    expect(copies.get('https://bidplus.gem.gov.in/showbidDocument/9846120')).toBe(files.bid);
    expect(JSON.parse(tender.document_links_json)).toEqual([{ url: 'https://bidplus.gem.gov.in/showbidDocument/9846120', fileName: 'GeM bid GEM-2026-B-7993226.pdf' }]);
    expect(tender.detail_text).toContain('Not saved by TenderAssist; download from GeM if needed:');
    expect(tender.closing_date).toBe('07-Oct-2026 12:00 PM');
  });

  it('stops with a plain message when no file is a GeM bid', async () => {
    const result = await runGemImport(deps(), jobId, config(['Facility Management Services']), [{ fileName: 'letter.pdf', data: files.other }], () => {});
    expect(result.outcome).toBe('ABORTED');
    expect(result.abortReason).toContain('None of the added files is a GeM bid document');
  });

  it('never counts as a search of its day', () => {
    const configs = new RunConfigurationRepository(db);
    configs.saveForJob(jobId, config(['Facility Management Services']));
    jobs.markImport(jobId);
    db.prepare("UPDATE jobs SET state = 'COMPLETE', created_at = '2026-12-06T10:00:00.000Z' WHERE id = ?").run(jobId);
    expect(configs.listCompletedRunDates('gem')).toEqual([]);
    expect(configs.searchedUntil('gem', '2026-12-05')).toBeNull();
  });
});
