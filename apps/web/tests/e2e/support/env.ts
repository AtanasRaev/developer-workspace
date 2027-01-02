import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { assertTestDatabaseUrl, databaseIdentity } from "../../../prisma/db-target-guard";
import { SERVER_LOG_KEY } from "./start-server";

/**
 * Settings for the E2E tests. The E2E server uses the test database and synthetic values only.
 * Do not add real secrets or real email addresses here.
 */

const port = process.env.E2E_PORT ?? "3100";
export const E2E_PORT = Number(port);
if (!/^[0-9]+$/.test(port) || E2E_PORT < 1024 || E2E_PORT > 65535) {
  throw new Error("E2E_PORT must be a whole number from 1024 to 65535.");
}

export const BASE_URL = `http://localhost:${E2E_PORT}`;

/** The E2E users. Only these emails are in the allowlist of the E2E server. */
export const E2E_USERS = {
  frameOwner: { name: "River North", email: "frame-owner@example.test" },
  frameMember: { name: "Linden Park", email: "frame-member@example.test" },
  frameChecks: { name: "Taylor Lane", email: "frame-checks@example.test" },
  forms: { name: "Form Tester", email: "e2e-forms@example.test" },
  prepareRates: { name: "Dale Lake", email: "prepare-rates@example.test" },
  preparePages: { name: "Dale Lake", email: "prepare-pages@example.test" },
  prepareConflict: { name: "Dale Lake", email: "prepare-conflict@example.test" },
  prepareLost: { name: "Dale Lake", email: "prepare-lost@example.test" },
  prepareGuard: { name: "Dale Lake", email: "prepare-guard@example.test" },
  prepareNext: { name: "Dale Lake", email: "prepare-next@example.test" },
  prepareViews: { name: "Dale Lake", email: "prepare-views@example.test" },
  prepareLinks: { name: "Dale Lake", email: "prepare-links@example.test" },
  billingRetryErrors: { name: "Dale Lake", email: "billing-retryerrors@example.test" },
  billingRetryAccess: { name: "Dale Lake", email: "billing-retryaccess@example.test" },
  billingDelayed: { name: "Dale Lake", email: "billing-delayed@example.test" },
  billingOverpayment: { name: "Dale Lake", email: "billing-overpayment@example.test" },
  billingEscape: { name: "Dale Lake", email: "billing-escape@example.test" },
  billingBoundary: { name: "Dale Lake", email: "billing-boundary@example.test" },
  billingPaste: { name: "Dale Lake", email: "billing-paste@example.test" },
  billingCaret: { name: "Dale Lake", email: "billing-caret@example.test" },
  billingUndo: { name: "Dale Lake", email: "billing-undo@example.test" },
  billingErrorFocus: { name: "Dale Lake", email: "billing-errorfocus@example.test" },
  billingTabs: { name: "Dale Lake", email: "billing-tabs@example.test" },
  billingDraft: { name: "Dale Lake", email: "billing-draft@example.test" },
  billingPay: { name: "Dale Lake", email: "billing-pay@example.test" },
  billingRetry: { name: "Dale Lake", email: "billing-retry@example.test" },
  billingReversed: { name: "Dale Lake", email: "billing-reversed@example.test" },
  billingLength: { name: "Dale Lake", email: "billing-length@example.test" },
  billingBlank: { name: "Dale Lake", email: "billing-blank@example.test" },
  billingFocus: { name: "Dale Lake", email: "billing-focus@example.test" },
  billingGuard: { name: "Dale Lake", email: "billing-guard@example.test" },
  billingPrint: { name: "Dale Lake", email: "billing-print@example.test" },
  billingOther: { name: "Robin Bell", email: "billing-other@example.test" },
  invoiceList: { name: "Dale Lake", email: "invoice-list@example.test" },
  invoicePaging: { name: "Dale Lake", email: "invoice-pages@example.test" },
  invoiceSearch: { name: "Dale Lake", email: "invoice-search@example.test" },
  invoiceAccess: { name: "Dale Lake", email: "invoice-access@example.test" },
  invoiceNext: { name: "Robin Bell", email: "invoice-next@example.test" },
  invoiceFilters: { name: "Dale Lake", email: "invoice-filters@example.test" },
  invoiceCancel: { name: "Dale Lake", email: "invoice-cancel@example.test" },
  invoiceArchived: { name: "Dale Lake", email: "invoice-archived@example.test" },
  reports: { name: "Alex Lane", email: "reports@example.test" },
  ledger: { name: "Ellis Ford", email: "ledger@example.test" },
  budgetRecovery: { name: "Ellis Ford", email: "budget-recovery@example.test" },
  budgetRemoval: { name: "Ellis Ford", email: "budget-removal@example.test" },
  budgetWrites: { name: "Ellis Ford", email: "budgetwrites@example.test" },
  clientWrites: { name: "Ellis Ford", email: "clientwrites@example.test" },
  financeLimits: { name: "Ellis Ford", email: "financelimits@example.test" },
  financeOther: { name: "Dale Lee", email: "finance-other@example.test" },
  budgetAccess: { name: "Ellis Ford", email: "budgetaccess@example.test" },
  finances: { name: "Ellis Ford", email: "finances@example.test" },
  financeTeam: { name: "Avery Lake", email: "finance-team@example.test" },
  manualPersonal: { name: "Riley May", email: "manual-personal@example.test" },
  manualRetry: { name: "Lee Ray", email: "manual-retry@example.test" },
  manualSession: { name: "Taylor Noon", email: "manual-session@example.test" },
  manualOwner: { name: "Jules Oak", email: "manual-owner@example.test" },
  manualMember: { name: "Sam Lake", email: "manual-member@example.test" },
  manualErrors: { name: "Jo Park", email: "manual-errors@example.test" },
  manualHistory: { name: "Alex Gray", email: "manual-history@example.test" },
  timeFocus: { name: "Quinn Bell", email: "time-focus@example.test" },
  timeOther: { name: "Lee Dawn", email: "time-other@example.test" },
  timeLeave: { name: "Sam Dale", email: "time-leave@example.test" },
  timeStopRetry: { name: "Ali Lake", email: "time-retry@example.test" },
  timeRename: { name: "Robin May", email: "time-rename@example.test" },
  timePersonal: { name: "Lynn Hale", email: "time-personal@example.test" },
  timeOwner: { name: "Finn Gale", email: "time-owner@example.test" },
  timeMember: { name: "Jules Lane", email: "time-member@example.test" },
  timeChanges: { name: "Alex Day", email: "time-changes@example.test" },
  sessionOwner: { name: "Taylor Brooks", email: "session-owner@example.test" },
  sessionRecorder: { name: "Lee Hill", email: "session-recorder@example.test" },
  sessionPeer: { name: "Sam Grant", email: "session-peer@example.test" },
  sessionPersonal: { name: "Maya Lake", email: "session-personal@example.test" },
  sessionForward: { name: "Kit Stone", email: "session-forward@example.test" },
  sessionBack: { name: "Lee Lane", email: "session-back@example.test" },
  sessionEdit: { name: "Alex Park", email: "session-edit@example.test" },
  historyOwner: { name: "Morgan Reed", email: "history-owner@example.test" },
  historyMember: { name: "Lee Kim", email: "history-member@example.test" },
  historySecond: { name: "Alex Park", email: "history-second@example.test" },
  historyPersonal: { name: "Taylor Lane", email: "history-personal@example.test" },
  historySearch: { name: "Robin Bell", email: "history-search@example.test" },
  historyMidnight: { name: "Drew Vale", email: "history-midnight@example.test" },
  historyZone: { name: "Kit Bell", email: "history-zone@example.test" },
  historyWeek: { name: "Pat West", email: "history-week@example.test" },
  historyCount: { name: "Lee Lane", email: "history-count@example.test" },
  historyPeriods: { name: "Arden West", email: "history-periods@example.test" },
  taskTransfer: { name: "Sam Jordan", email: "task-transfer@example.test" },
  taskRemoved: { name: "Taylor Vale", email: "task-removed@example.test" },
  taskMove: { name: "Jo Miles", email: "task-move@example.test" },
  taskReader: { name: "Jamie River", email: "task-reader@example.test" },
  taskLead: { name: "Alex Morgan", email: "task-lead@example.test" },
  taskPaging: { name: "Casey Lane", email: "task-paging@example.test" },
  taskNetwork: { name: "Dana Hill", email: "task-network@example.test" },
  taskEmpty: { name: "Lynn Fox", email: "task-empty@example.test" },
  taskCounts: { name: "Kit Field", email: "task-counts@example.test" },
  taskWriter: { name: "Ellis Ford", email: "task-writer@example.test" },
  taskManager: { name: "Bri Lake", email: "task-manager@example.test" },
  taskMember: { name: "Pat Stone", email: "task-member@example.test" },
  taskCreate: { name: "Sam Lee", email: "task-create@example.test" },
  taskLost: { name: "Jules Lake", email: "task-lost@example.test" },
  taskRepeat: { name: "Jules Pike", email: "task-retry@example.test" },
  taskExpiry: { name: "Robin Pine", email: "task-expiry@example.test" },
  taskNavigate: { name: "Finn May", email: "task-navigate@example.test" },
  taskDelay: { name: "Kay March", email: "task-delay@example.test" },
  taskLoad: { name: "Sky Hall", email: "task-load@example.test" },
  taskSignOut: { name: "Kit Ridge", email: "task-sign-out@example.test" },
  taskDraft: { name: "Kim Park", email: "task-draft@example.test" },
  taskDraftOwner: { name: "Kim Park", email: "task-draft-owner@example.test" },
  directoryConflict: { name: "Alex Morgan", email: "directoryconflict@example.test" },
  directoryTimer: { name: "Alex Morgan", email: "directorytimer@example.test" },
  directoryFilter: { name: "Alex Morgan", email: "directoryfilter@example.test" },
  directoryRefresh: { name: "Alex Morgan", email: "refresh@example.test" },
  directoryCreated: { name: "Alex Morgan", email: "directorycreated@example.test" },
  directoryDeadline: { name: "Alex Morgan", email: "directorydeadline@example.test" },
  directoryHistory: { name: "Alex Morgan", email: "directoryhistory@example.test" },
  directoryWrites: { name: "Dale Lake", email: "directory-writes@example.test" },
  directoryChoices: { name: "Dale Lake", email: "directory-choices@example.test" },
  directoryClients: { name: "Dale Lake", email: "directory-clients@example.test" },
  settingsResetDeadline: { name: "Alex Morgan", email: "settingsresetdeadline@example.test" },
  settingsTokenDeadline: { name: "Alex Morgan", email: "settingstokendeadline@example.test" },
  directoryOwner: { name: "Alex Morgan", email: "directory-owner@example.test" },
  directoryMember: { name: "Jamie River", email: "directory-member@example.test" },
  directoryPersonal: { name: "Casey Green", email: "directory-personal@example.test" },
  directoryRecovery: { name: "Riley Hart", email: "directory-recovery@example.test" },
  directoryChanges: { name: "Sam Lee", email: "directory-changes@example.test" },
  settingsOwner: { name: "Riley Hart", email: "e2e-settings-owner@example.test" },
  settingsProfile: { name: "Alex Morgan", email: "e2e-settings-profile@example.test" },
  settingsTabs: { name: "Alex Morgan", email: "e2e-settings-tabs@example.test" },
  settingsPreferences: { name: "Alex Morgan", email: "e2e-settings-preferences@example.test" },
  settingsSecurity: { name: "Alex Morgan", email: "e2e-settings-security@example.test" },
  settingsPassword: { name: "Alex Morgan", email: "e2e-settings-password@example.test" },
  settingsFeedbackOther: { name: "Alex Morgan", email: "e2e-settings-feedback-other@example.test" },
  settingsFeedback: { name: "Alex Morgan", email: "e2e-settings-feedback@example.test" },
  settingsRefused: { name: "Alex Morgan", email: "e2e-settings-refused@example.test" },
  settingsOffline: { name: "Alex Morgan", email: "e2e-settings-offline@example.test" },
  settingsUnavailable: { name: "Alex Morgan", email: "e2e-settings-unavailable@example.test" },
  settingsConfirmed: { name: "Alex Morgan", email: "e2e-settings-confirmed@example.test" },
  settingsSlow: { name: "Alex Morgan", email: "e2e-settings-slow@example.test" },
  settingsTimeout: { name: "Alex Morgan", email: "e2e-settings-timeout@example.test" },
  settingsRepeat: { name: "Alex Morgan", email: "e2e-settings-repeat@example.test" },
  settingsNarrow: { name: "Alex Morgan", email: "e2e-settings-narrow@example.test" },
  settingsLength: { name: "Alex Morgan", email: "e2e-settings-length@example.test" },
  settingsMismatch: { name: "Alex Morgan", email: "e2e-settings-mismatch@example.test" },
  settingsLengthOnly: { name: "Alex Morgan", email: "e2e-settings-lengthonly@example.test" },
  settingsDuplicates: { name: "Alex Morgan", email: "e2e-settings-duplicates@example.test" },
  settingsArchivedTokens: {
    name: "Alex Morgan",
    email: "e2e-settings-archived-tokens@example.test",
  },
  settingsTokenLabel: { name: "Alex Morgan", email: "e2e-settings-token-label@example.test" },
  settingsFocus: { name: "Alex Morgan", email: "e2e-settings-focus@example.test" },
  settingsTokens: { name: "Alex Morgan", email: "e2e-settings-tokens@example.test" },
  settingsLimits: { name: "Alex Morgan", email: "e2e-settings-limits@example.test" },
  settingsUnknown: { name: "Alex Morgan", email: "e2e-settings-unknown@example.test" },
  settingsExpiry: { name: "Alex Morgan", email: "e2e-settings-expiry@example.test" },
  settingsDownloads: { name: "Alex Morgan", email: "e2e-settings-downloads@example.test" },
  settingsIdle: { name: "Alex Morgan", email: "e2e-settings-idle@example.test" },
  settingsEnded: { name: "Alex Morgan", email: "e2e-settings-ended@example.test" },
  settingsLostFirst: { name: "Alex Morgan", email: "e2e-settings-lostfirst@example.test" },
  settingsFrameFirst: { name: "Alex Morgan", email: "e2e-settings-framefirst@example.test" },
  settingsResetSuccess: { name: "Alex Morgan", email: "e2e-settings-resetsuccess@example.test" },
  settingsResetRefusal: { name: "Alex Morgan", email: "e2e-settings-resetrefusal@example.test" },
  settingsOthersSuccess: { name: "Alex Morgan", email: "e2e-settings-otherssuccess@example.test" },
  settingsOthersRefusal: { name: "Alex Morgan", email: "e2e-settings-othersrefusal@example.test" },
  settingsSlowBody: { name: "Alex Morgan", email: "e2e-settings-slowbody@example.test" },
  settingsLateHere: { name: "Alex Morgan", email: "e2e-settings-latehere@example.test" },
  settingsUnknownReset: { name: "Alex Morgan", email: "e2e-settings-unknownreset@example.test" },
  settingsOnlyReset: { name: "Alex Morgan", email: "e2e-settings-onlyreset@example.test" },
  settingsOnlyOthers: { name: "Alex Morgan", email: "e2e-settings-onlyothers@example.test" },
  settingsFrame: { name: "Alex Morgan", email: "e2e-settings-frame@example.test" },
  settingsLate: { name: "Alex Morgan", email: "e2e-settings-late@example.test" },
  settingsLost: { name: "Alex Morgan", email: "e2e-settings-lost@example.test" },
  settingsMember: { name: "Alex Morgan", email: "e2e-settings-member@example.test" },
  appearance: { name: "Test User", email: "e2e-appearance@example.test" },
  shellHints: { name: "Alex Morgan", email: "e2e-shell-hints@example.test" },
  shellBounds: { name: "Alex Morgan", email: "e2e-shell-bounds@example.test" },
  shellSettings: { name: "Alex Morgan", email: "e2e-shell-settings@example.test" },
  shellScroll: { name: "Alex Morgan", email: "e2e-shell-scroll@example.test" },
  shellPadding: { name: "Alex Morgan", email: "e2e-shell-padding@example.test" },
  shellAux: { name: "Alex Morgan", email: "e2e-shell-aux@example.test" },
  shellSkip: { name: "Alex Morgan", email: "e2e-shell-skip@example.test" },
  shellFailures: { name: "Alex Morgan", email: "e2e-shell-failures@example.test" },
  shellmouse1280: { name: "Alex Morgan", email: "e2e-shellmouse1280@example.test" },
  shellmouse390: { name: "Alex Morgan", email: "e2e-shellmouse390@example.test" },
  shelltouch1280: { name: "Alex Morgan", email: "e2e-shelltouch1280@example.test" },
  shelltouch390: { name: "Alex Morgan", email: "e2e-shelltouch390@example.test" },
  shellStream: { name: "Alex Morgan", email: "e2e-shell-stream@example.test" },
  shellHelp: { name: "Alex Morgan", email: "e2e-shell-help@example.test" },
  shellArrival: { name: "Alex Morgan", email: "e2e-shell-arrival@example.test" },
  shellFocus: { name: "Alex Morgan", email: "e2e-shell-focus@example.test" },
  shellCreate: { name: "Alex Morgan", email: "e2e-shellcreate@example.test" },
  shellInvoice: { name: "Alex Morgan", email: "e2e-shell-invoice@example.test" },
  shellHandover: { name: "Alex Morgan", email: "e2e-shell-handover@example.test" },
  shellBackdrop: { name: "Alex Morgan", email: "e2e-shell-backdrop@example.test" },
  shellFallback: { name: "Alex Morgan", email: "e2e-shell-fallback@example.test" },
  shellMobile: { name: "Alex Morgan", email: "e2e-shell-mobile@example.test" },
  shellAxe: { name: "Alex Morgan", email: "e2e-shell-axe@example.test" },
  shellSignOut: { name: "Alex Morgan", email: "e2e-shell-signout@example.test" },
  shellOwner: { name: "Alex Morgan", email: "e2e-shell-owner@example.test" },
  shellMember: { name: "Sam Lee", email: "e2e-shell-member@example.test" },
  shellRepair: { name: "Alex Morgan", email: "e2e-shell-repair@example.test" },
  shellFinal20: { name: "Alex Morgan", email: "e2e-shell-final20@example.test" },
  shellFinal40: { name: "Alex Morgan", email: "e2e-shell-final40@example.test" },
  shellAreas: { name: "Alex Morgan", email: "e2e-shell-areas@example.test" },
  shellEdges1280: { name: "Alex Morgan", email: "e2e-shell-edges1280@example.test" },
  shellEdges390: { name: "Alex Morgan", email: "e2e-shell-edges390@example.test" },
  shellCover: { name: "Alex Morgan", email: "e2e-shell-cover@example.test" },
  shellRelease: { name: "Alex Morgan", email: "e2e-shell-release@example.test" },
  shellInterrupt: { name: "Alex Morgan", email: "e2e-shell-interrupt@example.test" },
  shellEvents: { name: "Alex Morgan", email: "e2e-shell-events@example.test" },
  shellKeys: { name: "Alex Morgan", email: "e2e-shell-keys@example.test" },
  shellZoom: { name: "Alex Morgan", email: "e2e-shell-zoom@example.test" },
  shellPress: { name: "Alex Morgan", email: "e2e-shell-press@example.test" },
  shellAxeLoading: { name: "Alex Morgan", email: "e2e-shell-axeloading@example.test" },
  shellPaging: { name: "Alex Morgan", email: "e2e-shell-paging@example.test" },
  shellPages: { name: "N".repeat(200), email: "e2e-shell-pages@example.test" },
  matrixOwner: { name: "Matrix Owner", email: "e2e-matrix-owner@example.test" },
  matrixOutsider: { name: "Matrix Outsider", email: "e2e-matrix-outsider@example.test" },
  feedbackDraft: { name: "Feedback Draft", email: "e2e-feedback-draft@example.test" },
  feedbackAdmin: { name: "Feedback Admin", email: "e2e-feedback-admin@example.test" },
  feedbackUser: { name: "Feedback User", email: "e2e-feedback-user@example.test" },
  feedbackPending: { name: "Feedback Pending", email: "e2e-feedback-pending@example.test" },
  feedbackRetry: { name: "Feedback Retry", email: "e2e-feedback-retry@example.test" },
  feedbackTextEdit: { name: "Feedback Text Edit", email: "e2e-feedback-text-edit@example.test" },
  feedbackCategoryEdit: {
    name: "Feedback Category Edit",
    email: "e2e-feedback-category-edit@example.test",
  },
  feedbackRetryAfterTimeout: {
    name: "Feedback Retry After Timeout",
    email: "e2e-feedback-retry-after-timeout@example.test",
  },
  feedbackEditAfterTimeout: {
    name: "Feedback Edit After Timeout",
    email: "e2e-feedback-edit-after-timeout@example.test",
  },
  feedbackClearAfterTimeout: {
    name: "Feedback Clear After Timeout",
    email: "e2e-feedback-clear-after-timeout@example.test",
  },
  feedbackLength: { name: "Feedback Length", email: "e2e-feedback-length@example.test" },
  platformAdmin: { name: "Platform Admin", email: "e2e-platform-admin@example.test" },
  planRecipient: { name: "Plan Recipient", email: "e2e-plan-recipient@example.test" },
  billingUser: { name: "Billing User", email: "e2e-billing-user@example.test" },
  accessibility: { name: "Accessibility Tester", email: "e2e-a11y@example.test" },
  accessibilityTeam: { name: "Team Owner", email: "e2e-a11y-team@example.test" },
  accessibilityAuth: { name: "Account Tester", email: "e2e-a11y-auth@example.test" },
  guide: { name: "Guide User", email: "e2e-guide@example.test" },
  onboarding: { name: "First Run", email: "e2e-onboarding@example.test" },
  onboardingNoScript: { name: "First Run", email: "e2e-onboarding-no-script@example.test" },
  dataExport: { name: "Export User", email: "e2e-data-export@example.test" },
  recovery: { email: "e2e-recovery@example.com", name: "E2E Recovery User" },
  flow: { email: "e2e-flow@example.com", name: "E2E Flow User" },
  longName: { email: "e2e-long-name@example.com", name: "W".repeat(200) },
  teamWorkspace: { email: "e2e-team-workspace@example.com", name: "E2E Team Owner" },
  teamWorkspacePagination: { email: "e2e-team-pagination@example.com", name: "E2E Team Owner" },
  teamPageOwner: { name: "Robin Bell", email: "teampage-owner@example.test" },
  teamPageMember: { name: "Mika Lane", email: "teampage-member@example.test" },
  teamPageOther: { name: "Jean Green", email: "teampage-other@example.test" },
  presence: { email: "e2e-presence@example.com", name: "E2E Presence Owner" },
  invitationOwner: { email: "e2e-invitation-owner@example.com", name: "E2E Invitation Owner" },
  invitationGuest: { email: "e2e-invitation-guest@example.com", name: "E2E Invitation Guest" },
  projects: { email: "e2e-projects@example.com", name: "E2E Project Owner" },
  receivedReports: { email: "e2e-received-reports@example.com", name: "E2E Report Owner" },
  herdrLive: { email: "e2e-herdr-live@example.com", name: "Synthetic Owner" },
  herdrStaleTarget: { email: "e2e-herdr-stale-target@example.com", name: "Synthetic Owner" },
  herdrFocus: { email: "e2e-herdr-focus@example.com", name: "Synthetic Owner" },
  herdrAuto: { email: "e2e-herdr-auto@example.com", name: "Synthetic Owner" },
  herdrQueue: { email: "e2e-herdr-queue@example.com", name: "Synthetic Owner" },
  alertHistory: { email: "alerthistory@example.com", name: "Synthetic Owner" },
  alertSettings: { email: "alertsettings@example.com", name: "Synthetic Owner" },
  alertNative: { email: "alertnative@example.com", name: "Synthetic Owner" },
  herdrLinkCount: { email: "herdrlinkcount@example.com", name: "Synthetic Owner" },
  alertList: { email: "alerts-list@example.com", name: "Alex Lane" },
  alertPaging: { email: "alerts-pages@example.com", name: "Synthetic Owner" },
  alertChanges: { email: "alerts-changes@example.com", name: "Synthetic Owner" },
  alertFilters: { email: "alerts-filters@example.com", name: "Synthetic Owner" },
  alertExpired: { email: "alerts-expired@example.com", name: "Synthetic Owner" },
  herdrCore: { email: "e2e-herdr-core@example.com", name: "Synthetic Owner" },
  namesDouble: { name: "Sky Lake", email: "namesdouble@example.test" },
  namesRows: { name: "Sky Lake", email: "namesrows@example.test" },
  namesLeave: { name: "Sky Lake", email: "namesleave@example.test" },
  agentLeave: { name: "Sky Lake", email: "agentleave@example.test" },
  agentSaved: { name: "Sky Lake", email: "agentsaved@example.test" },
  namesBatch: { name: "Sky Lake", email: "names-batch@example.test" },
  namesLimit: { name: "Sky Lake", email: "names-limit@example.test" },
  namesStale: { name: "Sky Lake", email: "names-stale@example.test" },
  namesEdit: { name: "Sky Lake", email: "names-edit@example.test" },
  namesRefresh: { name: "Sky Lake", email: "names-refresh@example.test" },
  namesPrivacy: { name: "Sky Lake", email: "names-privacy@example.test" },
  agentDetails: { name: "Sky Page", email: "agent-details@example.test" },
  agentCollision: { name: "Synthetic Owner", email: "agent-collision@example.test" },
  agentDismiss: { name: "Synthetic Owner", email: "agent-dismiss@example.test" },
  agentRename: { name: "Synthetic Owner", email: "agent-rename@example.test" },
  agentExit: { name: "Synthetic Owner", email: "agent-exit@example.test" },
  agentMove: { name: "Lee Sky", email: "agent-move@example.test" },
  agentRetry: { name: "Sol Ray", email: "agent-retry@example.test" },
  agentStale: { name: "Kim Sky", email: "agent-stale@example.test" },
  agentLegacy: { name: "Rae Lake", email: "agent-legacy@example.test" },
  agentDrop: { name: "Jan Sky", email: "agent-drop@example.test" },
  agentError: { name: "Tim Sky", email: "agent-error@example.test" },
  agentHead: { name: "Lee Star", email: "agent-head@example.test" },
  agentRead: { name: "Sam Gray", email: "agent-read@example.test" },
  agentForeign: { name: "Kai Gale", email: "agent-foreign@example.test" },
  herdrMonitoring: { email: "e2e-herdr-monitoring@example.com", name: "E2E Herdr Monitor" },
  herdrEmptyDevices: { email: "e2e-herdr-empty-devices@example.com", name: "E2E Herdr Monitor" },
  agentDay: { email: "agent-day@example.test", name: "Sky North" },
  agentLimits: { email: "agent-limits@example.test", name: "Ash North" },
  agentLarge: { email: "agent-large@example.test", name: "Dale North" },
  agentDates: { email: "agent-dates@example.test", name: "Kim North" },
  agentFilter: { email: "agent-filter@example.test", name: "River North" },
  herdrHistory: { email: "e2e-herdr-history@example.com", name: "E2E Herdr History" },
  herdrAlerts: { email: "e2e-herdr-alerts@example.com", name: "E2E Herdr Alerts" },
  herdrFilteredAlerts: {
    email: "e2e-herdr-filtered-alerts@example.com",
    name: "E2E Herdr Filtered Alerts",
  },
  herdrAlertsOnePage: { email: "e2e-herdr-alerts-one-page@example.com", name: "E2E Herdr Alerts" },
  herdrAlertsTwoPages: {
    email: "e2e-herdr-alerts-two-pages@example.com",
    name: "E2E Herdr Alerts",
  },
  herdrAlertsNewerClear: {
    email: "e2e-herdr-alerts-newer-clear@example.com",
    name: "E2E Herdr Alerts",
  },
  herdrRefresh: { email: "e2e-herdr-refresh@example.com", name: "E2E Herdr Refresh" },
  herdrLinkRefresh: { email: "e2e-herdr-link-refresh@example.com", name: "E2E Herdr Link Refresh" },
  herdrTargetSearch: {
    email: "e2e-herdr-target-search@example.com",
    name: "E2E Herdr Target Search",
  },
  herdrDuplicateTargets: {
    email: "e2e-herdr-duplicate-targets@example.com",
    name: "E2E Herdr Duplicate Targets",
  },
  devicesPreSave: { email: "devices-presave@example.com", name: "Synthetic Owner" },
  devicesWarnings: { email: "devices-warnings@example.com", name: "Synthetic Owner" },
  devicesConfirmed: { email: "devices-confirmed@example.com", name: "Synthetic Owner" },
  devicesOutside: { email: "devices-outside@example.com", name: "Synthetic Owner" },
  devicesCopy: { email: "device-copy@example.com", name: "Synthetic Owner" },
  devicesDraft: { email: "device-draft@example.com", name: "Synthetic Owner" },
  devicesList: { email: "device-list@example.com", name: "Synthetic Owner" },
  devicesLost: { email: "device-lost@example.com", name: "Synthetic Owner" },
  devicesRace: { email: "device-race@example.com", name: "Synthetic Owner" },
  devicesLeave: { email: "device-leave@example.com", name: "Synthetic Owner" },
  herdrDevices: { email: "e2e-herdr-devices@example.com", name: "E2E Herdr Owner" },
  projectConflict: { email: "e2e-project-conflict@example.com", name: "E2E Conflict Owner" },
  projectRetry: { email: "e2e-project-retry@example.com", name: "E2E Retry Owner" },
  tasks: { email: "e2e-tasks@example.com", name: "E2E Task Owner" },
  taskConflict: { email: "e2e-task-conflict@example.com", name: "E2E Task Conflict Owner" },
  taskRetry: { email: "e2e-task-retry@example.com", name: "E2E Task Retry Owner" },
  timeEntries: { email: "e2e-time-entries@example.com", name: "E2E Time Entry Owner" },
  timeRetry: { email: "e2e-time-retry@example.com", name: "E2E Time Retry Owner" },
  timerRefresh: { email: "e2e-timer-refresh@example.com", name: "E2E Timer Refresh Owner" },
  timerRecovery: { email: "e2e-timer-recovery@example.com", name: "E2E Timer Owner" },
  timerRetry: { email: "e2e-timer-retry@example.com", name: "E2E Timer Retry Owner" },
  timerZone: { email: "e2e-timer-zone@example.com", name: "E2E Timer Zone Owner" },
  terminalStart: { email: "e2e-terminal-start@example.com", name: "E2E Terminal Owner" },
  earnings: { email: "e2e-earnings@example.com", name: "E2E Earnings Owner" },
  invoiceOwner: { email: "e2e-invoice-owner@example.com", name: "E2E Invoice Owner" },
  invoiceMember: { email: "e2e-invoice-member@example.com", name: "E2E Invoice Member" },
  invoiceOutsider: { email: "e2e-invoice-outsider@example.com", name: "E2E Invoice Outsider" },
  monthlyDashboard: { email: "e2e-monthly@example.com", name: "E2E Monthly Dashboard Owner" },
  githubOwner: { name: "Morgan Lee", email: "e2e-u2-owner@example.com" },
  githubMember: { name: "Sam Rivera", email: "e2e-u2-member@example.com" },
  githubPersonal: { name: "Avery Quinn", email: "e2e-u2-personal@example.com" },
  githubRepository: { email: "e2e-github-repository@example.com", name: "E2E GitHub Owner" },
  githubPullRequests: {
    email: "e2e-github-pull-requests@example.com",
    name: "E2E GitHub Pull Request Owner",
  },
  manualLinks: { email: "e2e-manual-links@example.com", name: "E2E Manual Links Owner" },
  manualLinksRetry: {
    email: "e2e-manual-links-retry@example.com",
    name: "E2E Manual Links Retry Owner",
  },
  timeSummary: { email: "e2e-time-summary@example.com", name: "E2E Time Summary Owner" },
  /** The no-JavaScript tests submit this email. The server must not create an account for it. */
  noScript: { email: "e2e-no-script@example.com", name: "E2E No Script User" },
} as const;

/** A synthetic password (15 to 128 characters). It is not a secret. */
export const E2E_PASSWORD = randomBytes(24).toString("base64url");

/** A synthetic secret for the E2E server only. It is not a secret. */
const E2E_AUTH_SECRET = randomBytes(24).toString("base64url");

export const E2E_GITHUB_BINDING = {
  workspaceId: "00000000-0000-4000-8000-000000000044",
  appId: 11,
  installationId: 22,
  accountId: 33,
  accountType: "User",
  repositoryId: 44,
};

const ENV_FILE = join(import.meta.dirname, "..", "..", "..", ".env");

/**
 * Reads only the three database URLs: first from the process environment (CI), then from
 * apps/web/.env. Other values in the file are not read, and the file is not loaded into
 * `process.env`. DATABASE_URL and DIRECT_URL are used only for the guard comparison.
 */
function databaseUrls(): {
  test: string | undefined;
  others: (string | undefined)[];
} {
  const file = existsSync(ENV_FILE) ? parseEnv(readFileSync(ENV_FILE, "utf8")) : {};
  const pick = (key: "TEST_DATABASE_URL" | "DATABASE_URL" | "DIRECT_URL") =>
    process.env[key] ?? file[key];
  return { test: pick("TEST_DATABASE_URL"), others: [pick("DATABASE_URL"), pick("DIRECT_URL")] };
}

let checkedUrl: string | undefined;

/** TEST_DATABASE_URL after the test database guard (the same guard as the integration tests). */
export function testDatabaseUrl(): string {
  if (checkedUrl === undefined) {
    const { test, others } = databaseUrls();
    checkedUrl = assertTestDatabaseUrl(test, others);
  }
  return checkedUrl;
}

function runtimeDatabaseUrl(): string {
  const test = testDatabaseUrl();
  const runtime = process.env.DEVWS_TEST_RUNTIME_DATABASE_URL;
  if (!runtime) return test;
  const expected = databaseIdentity(test);
  const local = databaseIdentity(assertTestDatabaseUrl(runtime, databaseUrls().others));
  if (
    !["127.0.0.1", "::1"].includes(local.host) ||
    local.host !== expected.host ||
    local.port !== expected.port ||
    local.database !== expected.database ||
    local.user !== "devws_app_runtime"
  ) {
    throw new Error("E2E: runtime must use the dedicated role in the same loopback test database.");
  }
  return runtime;
}

/**
 * The environment of the E2E server (`next build` and `next start`). `start-server.ts` gives the
 * server only these values and a few system variables (`PASSTHROUGH_KEYS`). The server does not
 * get other variables of the shell.
 *
 * `__NEXT_PROCESSED_ENV` stops Next.js from loading apps/web/.env (`@next/env` skips the files
 * when this value is set).
 */
export function serverEnv(databaseUrl: string = runtimeDatabaseUrl()): Record<string, string> {
  return {
    __NEXT_PROCESSED_ENV: "true",
    NEXT_TELEMETRY_DISABLED: "1",
    DATABASE_URL: databaseUrl,
    // The server does not use DIRECT_URL. It is the same test URL, so that no other value can apply.
    DIRECT_URL: databaseUrl,
    BETTER_AUTH_SECRET: E2E_AUTH_SECRET,
    BETTER_AUTH_URL: BASE_URL,
    MAIL_TRANSPORT: "capture",
    SIGNUP_ALLOWED_EMAILS: Object.values(E2E_USERS)
      .map((user) => user.email)
      .join(","),
    // Private mode uses per-email limits for sign-in and sign-up.
    AUTH_TRUSTED_PROXY: "none",
    TRUSTED_PROXY_HOPS: "0",
    GITHUB_PILOT_BINDING: JSON.stringify(E2E_GITHUB_BINDING),
    // The browser test intercepts the listing API. An unparseable key prevents any real calls.
    GITHUB_PILOT_PRIVATE_KEY: "e2e-unparseable-key-for-browser-tests",
    // Enable the controls without a usable API key. The server rejects it before constructing
    // the Stripe SDK if a browser request reaches the real billing routes.
    ...(process.env.DEVWS_E2E_BILLING_ENABLED === "1"
      ? {
          STRIPE_SECRET_KEY: "e2e-no-stripe",
          STRIPE_WEBHOOK_SECRET: "whsec_e2e",
          STRIPE_PRO_PRICE_ID: "price_e2e",
        }
      : {}),
  };
}

/** The file that gets the output of `next start` (set in playwright.config.ts). */
export function serverLogFile(): string {
  const file = process.env[SERVER_LOG_KEY];
  if (!file) throw new Error(`E2E: ${SERVER_LOG_KEY} is not set.`);
  return file;
}
