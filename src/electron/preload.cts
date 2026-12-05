// src/electron/preload.cts
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { TenderAssistApi, AuthJobUpdate, AppNavigationCommand, LicenceView } from './ipcTypes.js';
import type { UpdateStatus } from './updateService.js';

const api: TenderAssistApi = {
  buildChannel: process.argv.includes('--tenderassist-channel=dev') ? 'dev' : 'prod',
  listJobs: () => ipcRenderer.invoke('list-jobs'),
  getRunSettings: () => ipcRenderer.invoke('get-run-settings'),
  saveRunSettings: (defaults) => ipcRenderer.invoke('save-run-settings', defaults),
  getPortalCategories: (portalId) => ipcRenderer.invoke('get-portal-categories', portalId),
  getGemCategoryCounts: (portalId, names) => ipcRenderer.invoke('get-gem-category-counts', portalId, names),
  getPortalOrganisations: (portalId) => ipcRenderer.invoke('get-portal-organisations', portalId),
  previewGemSearchWord: (word) => ipcRenderer.invoke('preview-gem-search-word', word),
  getWordSuggestions: () => ipcRenderer.invoke('get-word-suggestions'),
  getMissedTenders: () => ipcRenderer.invoke('get-missed-tenders'),
  getFamilySuggestions: (input) => ipcRenderer.invoke('get-family-suggestions', input),
  getCategoryHealth: (portalId) => ipcRenderer.invoke('get-category-health', portalId),
  suggestCategoryReplacements: (portalId, missingName) => ipcRenderer.invoke('suggest-category-replacements', portalId, missingName),
  markNewCategoriesLooked: (portalId) => ipcRenderer.invoke('mark-new-categories-looked', portalId),
  getPortalCredentialSettings: (portalId) => ipcRenderer.invoke('get-portal-credential-settings', portalId),
  savePortalCredentials: (portalId, input) => ipcRenderer.invoke('save-portal-credentials', portalId, input),
  getPublishingSettings: (portalId) => ipcRenderer.invoke('get-publishing-settings', portalId),
  savePublishingSettings: (portalId, settings) => ipcRenderer.invoke('save-publishing-settings', portalId, settings),
  getAutomationPacing: () => ipcRenderer.invoke('get-automation-pacing'),
  saveAutomationPacing: (settings) => ipcRenderer.invoke('save-automation-pacing', settings),
  selectPublishingFolder: (initialPath) => ipcRenderer.invoke('select-publishing-folder', initialPath),
  getRunHistory: (portalId) => ipcRenderer.invoke('get-run-history', portalId),
  openJobOutput: (jobId) => ipcRenderer.invoke('open-job-output', jobId),
  getRecoveryJob: () => ipcRenderer.invoke('get-recovery-job'),
  dismissRecoveryJob: (jobId) => ipcRenderer.invoke('dismiss-recovery-job', jobId),
  resumeJob: (jobId) => ipcRenderer.invoke('resume-job', jobId),
  saveTenderReview: (tenderId, decision, reason) => ipcRenderer.invoke('save-tender-review', tenderId, decision, reason),
  getUpdateStatus: () => ipcRenderer.invoke('get-update-status'),
  checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
  restartToInstallUpdate: () => ipcRenderer.invoke('restart-to-install-update'),
  onUpdateStatus: (callback) => {
    const listener = (_event: IpcRendererEvent, status: UpdateStatus) => callback(status);
    ipcRenderer.on('update-status', listener);
    return () => ipcRenderer.removeListener('update-status', listener);
  },
  runPreflight: (portalId) => ipcRenderer.invoke('run-preflight', portalId),
  setPortalBounds: (bounds) => ipcRenderer.invoke('set-portal-bounds', bounds),
  setPortalVisible: (visible) => ipcRenderer.invoke('set-portal-visible', visible),
  portalGoBack: () => ipcRenderer.invoke('portal-go-back'),
  portalReload: () => ipcRenderer.invoke('portal-reload'),
  getTextSize: () => ipcRenderer.invoke('get-text-size'),
  saveTextSize: (textSize) => ipcRenderer.invoke('save-text-size', textSize),
  getCompanyProfile: () => ipcRenderer.invoke('get-company-profile'),
  saveCompanyProfile: (profile) => ipcRenderer.invoke('save-company-profile', profile),
  getBidChecklist: (opportunityId) => ipcRenderer.invoke('get-bid-checklist', opportunityId),
  setChecklistTick: (opportunityId, itemKey, done) => ipcRenderer.invoke('set-checklist-tick', opportunityId, itemKey, done),
  markBidProgress: (opportunityId, step, note) => ipcRenderer.invoke('mark-bid-progress', opportunityId, step, note),
  getBidResults: () => ipcRenderer.invoke('get-bid-results'),
  getPortalZoom: (portalId) => ipcRenderer.invoke('get-portal-zoom', portalId),
  setPortalZoom: (portalId, percent) => ipcRenderer.invoke('set-portal-zoom', portalId, percent),
  launchDscSigner: (jobId) => ipcRenderer.invoke('launch-dsc-signer', jobId),
  refreshDscSigner: (jobId) => ipcRenderer.invoke('refresh-dsc-signer', jobId),
  cancelJob: (jobId) => ipcRenderer.invoke('cancel-job', jobId),
  openHelpLink: (url) => ipcRenderer.invoke('open-help-link', url),
  startJob: (config, untilDate, options) => ipcRenderer.invoke('start-job', config, untilDate, options),
  runMoreDates: (from, to, options) => ipcRenderer.invoke('run-more-dates', from, to, options),
  getDocumentsWaiting: (portalId) => ipcRenderer.invoke('get-documents-waiting', portalId),
  startDocumentRun: (portalId) => ipcRenderer.invoke('start-document-run', portalId),
  addGemBidPdfs: (portalId) => ipcRenderer.invoke('add-gem-bid-pdfs', portalId),
  getFollowedTenders: (portalId) => ipcRenderer.invoke('get-followed-tenders', portalId),
  startChangeCheck: (portalId) => ipcRenderer.invoke('start-change-check', portalId),
  checkChangesInRun: () => ipcRenderer.invoke('check-changes-in-run'),
  collectDocumentsInRun: () => ipcRenderer.invoke('collect-documents-in-run'),
  getLiveSession: () => ipcRenderer.invoke('get-live-session'),
  getDailyReport: (portalId, from, to) => ipcRenderer.invoke('get-daily-report', portalId, from, to),
  refreshWebsiteTotals: (portalId) => ipcRenderer.invoke('refresh-website-totals', portalId),
  getReportTenders: (portalId, from, to, category) => ipcRenderer.invoke('get-report-tenders', portalId, from, to, category),
  getTenderSummary: (opportunityId) => ipcRenderer.invoke('get-tender-summary', opportunityId),
  answerRunQuestion: (questionId, answer) => ipcRenderer.invoke('answer-run-question', questionId, answer),
  getGoogleDrive: (portalId) => ipcRenderer.invoke('get-google-drive', portalId),
  saveGoogleDrive: (portalId, input) => ipcRenderer.invoke('save-google-drive', portalId, input),
  connectGoogleDrive: (portalId) => ipcRenderer.invoke('connect-google-drive', portalId),
  checkGoogleDrive: (portalId) => ipcRenderer.invoke('check-google-drive', portalId),
  chooseGoogleDriveFolder: (portalId) => ipcRenderer.invoke('choose-google-drive-folder', portalId),
  disconnectGoogleDrive: (portalId) => ipcRenderer.invoke('disconnect-google-drive', portalId),
  openGoogleDriveFolder: (portalId) => ipcRenderer.invoke('open-google-drive-folder', portalId),
  getSignerStatus: () => ipcRenderer.invoke('get-signer-status'),
  getSetupChecklist: () => ipcRenderer.invoke('get-setup-checklist'),
  saveSetupChecklist: (change) => ipcRenderer.invoke('save-setup-checklist', change),
  installSigner: () => ipcRenderer.invoke('install-signer'),
  onSignerInstallProgress: (callback: (line: string) => void) => {
    const listener = (_event: IpcRendererEvent, line: string) => callback(line);
    ipcRenderer.on('signer-install-progress', listener);
    return () => ipcRenderer.removeListener('signer-install-progress', listener);
  },
  getReportSheets: () => ipcRenderer.invoke('get-report-sheets'),
  saveReportSheets: (mode: string) => ipcRenderer.invoke('save-report-sheets', mode),
  uploadEverythingToGoogleDrive: (portalId) => ipcRenderer.invoke('upload-everything-to-google-drive', portalId),
  openQuestionDocument: (questionId) => ipcRenderer.invoke('open-question-document', questionId),
  finishRun: () => ipcRenderer.invoke('finish-run'),
  showAppMenu: (x, y) => ipcRenderer.invoke('show-app-menu', x, y),
  switchPortalRun: (config, untilDate, options) => ipcRenderer.invoke('switch-portal-run', config, untilDate, options),
  getJobDetail: (jobId) => ipcRenderer.invoke('get-job-detail', jobId),
  deleteJob: (jobId) => ipcRenderer.invoke('delete-job', jobId),
  onJobUpdate: (callback) => {
    const listener = (_event: IpcRendererEvent, update: AuthJobUpdate) => callback(update);
    ipcRenderer.on('job-updated', listener);
    return () => ipcRenderer.removeListener('job-updated', listener);
  },
  getInbox: () => ipcRenderer.invoke('get-inbox'),
  decideTenders: (opportunityIds, decision, note) => ipcRenderer.invoke('decide-tenders', opportunityIds, decision, note),
  acknowledgeRuns: (jobIds) => ipcRenderer.invoke('acknowledge-runs', jobIds),
  acknowledgeTenderChanges: (opportunityIds) => ipcRenderer.invoke('acknowledge-tender-changes', opportunityIds),
  dismissRelatedTender: (opportunityId, otherId) => ipcRenderer.invoke('dismiss-related-tender', opportunityId, otherId),
  getTenders: () => ipcRenderer.invoke('get-tenders'),
  getTenderTimeline: (opportunityId) => ipcRenderer.invoke('get-tender-timeline', opportunityId),
  getTenderFile: (opportunityId) => ipcRenderer.invoke('get-tender-file', opportunityId),
  openTenderFolder: (opportunityId) => ipcRenderer.invoke('open-tender-folder', opportunityId),
  getPortalLock: () => ipcRenderer.invoke('get-portal-lock'),
  setPortalControl: (take) => ipcRenderer.invoke('set-portal-control', take),
  onPortalLock: (callback) => {
    const listener = (_event: IpcRendererEvent, state: { locked: boolean; overridden: boolean }) => callback(state);
    ipcRenderer.on('portal-lock', listener);
    return () => ipcRenderer.removeListener('portal-lock', listener);
  },
  getLicence: () => ipcRenderer.invoke('get-licence'),
  activateLicence: (key) => ipcRenderer.invoke('activate-licence', key),
  forgetLicenceSignIn: () => ipcRenderer.invoke('forget-licence-sign-in'),
  checkLicence: () => ipcRenderer.invoke('check-licence'),
  onLicenceChange: (callback) => {
    const listener = (_event: IpcRendererEvent, view: LicenceView) => callback(view);
    ipcRenderer.on('licence-changed', listener);
    return () => ipcRenderer.removeListener('licence-changed', listener);
  },
  onAppNavigation: (callback) => {
    const listener = (_event: IpcRendererEvent, command: AppNavigationCommand) => callback(command);
    ipcRenderer.on('app-navigate', listener);
    return () => ipcRenderer.removeListener('app-navigate', listener);
  },
};

contextBridge.exposeInMainWorld('tenderAssist', api);
