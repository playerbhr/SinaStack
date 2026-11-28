'use strict';

/**
 * Every user-facing string, in both languages.
 *
 * Persian is the default. Clinical terms (Vitals, Exam, Chief complaint, Final
 * diagnosis, Clinical explanation, Update) stay in English on purpose: the case
 * data itself is English, and translating medical vocabulary half-way would be
 * worse than leaving it verbatim. Structure, labels and instructions are
 * translated.
 *
 * Values are either strings or functions of their parameters.
 */

const DEFAULT_LANG = 'fa';
const LANGS = ['fa', 'en'];

function normalizeLang(value) {
  const lang = String(value || '')
    .trim()
    .toLowerCase();
  return LANGS.includes(lang) ? lang : DEFAULT_LANG;
}

const strings = {
  fa: {
    /* ------------------------------- buttons -------------------------------- */
    btnJoin: '🎮 پیوستن',
    btnStartStage: (stage) => `▶️ شروع مرحله ${stage}`,
    btnEndMatch: '🛑 پایان مسابقه',
    btnSubmit: '✅ ثبت پاسخ',
    btnOpenBot: '🤖 باز کردن ربات',
    btnStartGame: '✅ شروع بازی / Start',
    langName: { fa: 'پارسی', en: 'English' },

    /* ------------------------------ common labels ---------------------------- */
    caseLabel: 'کیس',
    specialtyLabel: 'تخصص',
    difficultyLabel: 'سطح',
    sourceLabel: 'منبع',
    statusLabel: 'وضعیت',
    reasonLabel: 'دلیل',
    patientLabel: 'بیمار',
    // Clinical terms: deliberately kept in English in Persian too.
    chiefComplaintLabel: 'Chief complaint',
    vitalsLabel: 'Vitals',
    examLabel: 'Exam',
    updateLabel: 'Update',
    finalDiagnosisLabel: 'Final diagnosis',
    clinicalExplanationLabel: 'Clinical explanation',
    promptLabel: 'صورت سؤال',
    selectionLimitLabel: 'حد انتخاب',
    timeLeftLabel: 'زمان باقیمانده',
    nextStageInLabel: 'زمان تا مرحله بعد',
    leaderboardLabel: 'جدول امتیازات',
    finalLeaderboardLabel: 'جدول نهایی',
    sharedResultsLabel: 'نتایج مشترک ارزیابی (Shared results)',
    notProvided: '(در فایل این کیس ثبت نشده است)',
    noPlayers: 'هنوز بازیکنی وارد نشده است.',
    playerFallback: 'بازیکن',
    points: 'امتیاز',
    optionsCount: (n) => `${n} گزینه`,
    stageIdLabel: (stage) => `مرحله ${stage}`,

    /* --------------------------------- titles -------------------------------- */
    languageTitle: '🌐 انتخاب زبان مسابقه',
    languageHint: 'زبان پرسشها و پیامهای این مسابقه را انتخاب کنید.\nChoose the language for this game.',
    matchCreatedTitle: '🏥 مسابقه استدلال بالینی',
    presentationTitle: '🏥 شرح کیس',
    updateTitle: '📈 Clinical update',
    matchEndedTitle: '🛑 مسابقه پایان یافت',
    matchExpiredTitle: '⌛ مسابقه لغو شد',
    matchCompleteTitle: '🏁 مسابقه تمام شد',
    stageStartedTitle: (stage) => `▶️ مرحله ${stage} شروع شد`,
    stageDmTitle: (stage) => `📋 مرحله ${stage}`,
    stageResultsTitle: (stage) => `📊 نتایج مرحله ${stage}`,

    /* ------------------------------ match bodies ----------------------------- */
    joinHint: '🎮 برای ورود، دکمه «پیوستن» را بزنید.',
    startHint: '▶️ ادمین بازی، مرحله ۱ را وقتی همه وارد شدند شروع می‌کند.',
    dmHint: '👥 سؤالها و پاسخها در پیام خصوصی است.',
    checkDM: '📬 پاسخها را در پیام خصوصی بفرستید.',
    goodLuck: 'موفق باشید 🍀',
    tapToggle: 'روی هر گزینه بزنید تا ✅ یا ⬜ شود.',
    pressSubmit: 'سپس دکمه «ثبت پاسخ» را بزنید.',
    takeYourTime: 'عجله نکنید ⏳',
    answerLocked: 'پاسخ ثبت شد',
    submitBody: 'صبر کنید — نتایج به‌زودی در گروه اعلام می‌شود 🔬',
    timeUp: 'زمان تمام شد',
    lockedBody: 'گزینه‌های انتخاب‌شده شما ثبت و امتیازدهی شد.',
    thanks: 'ممنون که بازی کردید! 🎲',
    startFresh: 'برای شروع دوباره /newgame را بزنید 🎮',
    cancelledStatus: 'لغو شد — امتیازی ثبت نمی‌شود',
    expiredReason: (minutes) => `هیچ دکمه‌ای در ${minutes} دقیقه لمس نشد`,
    stageStartHint: '▶️ ادمین می‌تواند همین حالا آن را شروع کند.',
    gg: 'بازی خوبی بود! 👏',

    /* --------------------------------- status -------------------------------- */
    statusStage: '🎯 مرحله',
    statusTime: '⏱ زمان باقیمانده',
    statusSubmitted: '📨 ثبت‌شده',
    statusJoining: '— (در حال پیوستن)',
    statusWaiting: '💡 در انتظار پیوستن بازیکنان.',

    /* ------------------------------ plain replies ---------------------------- */
    caseNotFound: 'کیس پیدا نشد.',
    invalidStageTransition: 'تغییر مرحله نامعتبر است.',
    stageNotRevealed: (stage, previous) =>
      `مرحله ${stage} شروع نمی‌شود: مرحله ${previous} هنوز بسته یا اعلام نشده است.`,
    noActiveMatch: 'مسابقه فعالی در این گروه نیست.',
    matchAlreadyActive: 'یک مسابقه در این گروه فعال است.',
    missingCaseId: 'روش استفاده: /newgame <case_id>',
    adminOnly: 'فقط ادمین.',
    notEnoughPlayers: (n) => `برای شروع حداقل ${n} بازیکن لازم است.`,
    joiningClosed: 'زمان ورود به مسابقه تمام شده است.',
    matchFull: 'ظرفیت مسابقه پر است.',
    joined: '✅ به مسابقه پیوستید. سؤالها در همین چت خصوصی می‌آید.',
    joinedToast: '✅ وارد شدید — سؤالها را در پیام خصوصی ببینید.',
    startBotFirst: 'اول ربات را باز کنید و Start را بزنید، سپس دوباره Join را لمس کنید.',
    startBotPrompt: (name) =>
      `${name} — ربات را باز کنید، Start را بزنید و دوباره Join را لمس کنید. سؤالها در پیام خصوصی می‌آید.`,
    alreadyJoined: 'قبلاً در این مسابقه شرکت کرده‌اید.',
    notAPlayer: 'شما در این مسابقه نیستید.',
    matchPaused: 'مسابقه متوقف است.',
    stageLocked: 'این مرحله قفل شده است.',
    selectionLimit: (n) => `حد انتخاب (${n}) پر شده است.`,
    matchMissing: 'مسابقه پیدا نشد.',
    paused: '⏸ مسابقه متوقف شد. زمان‌سنج متوقف است.',
    resumed: '▶️ مسابقه ادامه یافت.',
    cancelled: (caseId) => `🛑 مسابقه لغو شد — کیس ${caseId}.`,
    submitted: 'ثبت شد.',
    nothingToPause: 'چیزی برای توقف نیست.',
    nothingToResume: 'چیزی برای ادامه نیست.',
    welcome:
      'به SinaStack خوش آمدید 👋\nدر گروه با /join وارد مسابقه شوید و هر مرحله را همین‌جا در پیام خصوصی پاسخ دهید.',
    languageSaved: 'زبان انتخاب شد.',
  },

  en: {
    /* ------------------------------- buttons -------------------------------- */
    btnJoin: '🎮 Join',
    btnStartStage: (stage) => `▶️ Start Stage ${stage}`,
    btnEndMatch: '🛑 End Match',
    btnSubmit: '✅ Submit',
    btnOpenBot: '🤖 Open the bot',
    btnStartGame: '✅ Start game',
    langName: { fa: 'پارسی', en: 'English' },

    /* ------------------------------ common labels ---------------------------- */
    caseLabel: 'Case',
    specialtyLabel: 'Specialty',
    difficultyLabel: 'Difficulty',
    sourceLabel: 'Source',
    statusLabel: 'Status',
    reasonLabel: 'Reason',
    patientLabel: 'Patient',
    chiefComplaintLabel: 'Chief complaint',
    vitalsLabel: 'Vitals',
    examLabel: 'Exam',
    updateLabel: 'Update',
    finalDiagnosisLabel: 'Final diagnosis',
    clinicalExplanationLabel: 'Clinical explanation',
    promptLabel: 'Prompt',
    selectionLimitLabel: 'Selection limit',
    timeLeftLabel: 'Time left',
    nextStageInLabel: 'Next stage in',
    leaderboardLabel: 'Leaderboard',
    finalLeaderboardLabel: 'Final leaderboard',
    sharedResultsLabel: 'Shared investigation results',
    notProvided: '(not provided in this case file)',
    noPlayers: 'No players joined yet.',
    playerFallback: 'Player',
    points: 'pts',
    optionsCount: (n) => `${n} option(s)`,
    stageIdLabel: (stage) => `Stage ${stage}`,

    /* --------------------------------- titles -------------------------------- */
    languageTitle: '🌐 Choose the game language',
    languageHint: 'Choose the language for this game.\nزبان پرسش‌ها و پیام‌های این مسابقه را انتخاب کنید.',
    matchCreatedTitle: '🏥 CLINICAL REASONING MATCH',
    presentationTitle: '🏥 CASE PRESENTATION',
    updateTitle: '📈 CLINICAL UPDATE',
    matchEndedTitle: '🛑 MATCH ENDED',
    matchExpiredTitle: '⌛ MATCH CANCELLED',
    matchCompleteTitle: '🏁 MATCH COMPLETE',
    stageStartedTitle: (stage) => `▶️ STAGE ${stage} STARTED`,
    stageDmTitle: (stage) => `📋 STAGE ${stage}`,
    stageResultsTitle: (stage) => `📊 STAGE ${stage} RESULTS`,

    /* ------------------------------ match bodies ----------------------------- */
    joinHint: '🎮 Tap Join below to enter the match.',
    startHint: '▶️ The game admin starts Stage 1 when everyone is in.',
    dmHint: '👥 Questions and answers arrive in private chat.',
    checkDM: '📬 Check your private messages to answer.',
    goodLuck: 'Good luck! 🍀',
    tapToggle: 'Tap an option to toggle ✅ or ⬜.',
    pressSubmit: 'Then press Submit to lock your answer.',
    takeYourTime: 'Take your time ⏳',
    answerLocked: 'Answer locked',
    submitBody: 'Sit tight — the results drop in the group soon 🔬',
    timeUp: 'Time is up',
    lockedBody: 'Your current selection was locked and scored.',
    thanks: 'Thanks for playing! 🎲',
    startFresh: 'Start a fresh one with /newgame 🎮',
    cancelledStatus: 'cancelled — no scores will be recorded',
    expiredReason: (minutes) => `no button was tapped for ${minutes} minutes`,
    stageStartHint: '▶️ The admin can start it right away.',
    gg: 'GG — well played! 👏',

    /* --------------------------------- status -------------------------------- */
    statusStage: '🎯 Stage',
    statusTime: '⏱ Time remaining',
    statusSubmitted: '📨 Submitted',
    statusJoining: '— (joining)',
    statusWaiting: '💡 Waiting for players to join.',

    /* ------------------------------ plain replies ---------------------------- */
    caseNotFound: 'Case not found.',
    invalidStageTransition: 'Invalid stage transition.',
    stageNotRevealed: (stage, previous) =>
      `Cannot start stage ${stage}: stage ${previous} is still running or not revealed.`,
    noActiveMatch: 'No active match in this chat.',
    matchAlreadyActive: 'A match is already active in this chat.',
    missingCaseId: 'Usage: /newgame <case_id>',
    adminOnly: 'Admin only.',
    notEnoughPlayers: (n) => `Need at least ${n} player(s) to start.`,
    joiningClosed: 'Joining is closed.',
    matchFull: 'Match is full.',
    joined: "✅ You're in the match. Questions will arrive in this chat.",
    joinedToast: "✅ You're in — check your DMs for the questions.",
    startBotFirst: 'Open the bot and press Start first, then tap Join again.',
    startBotPrompt: (name) =>
      `${name} — open the bot, press Start, then tap Join again. The questions arrive by direct message.`,
    alreadyJoined: 'You already joined this match.',
    notAPlayer: 'You are not in this match.',
    matchPaused: 'The match is paused.',
    stageLocked: 'Stage already locked.',
    selectionLimit: (n) => `Selection limit reached (${n}).`,
    matchMissing: 'Match not found.',
    paused: '⏸ Match paused. The timer is frozen.',
    resumed: '▶️ Match resumed.',
    cancelled: (caseId) => `🛑 Match cancelled — Case ${caseId}.`,
    submitted: 'Submitted.',
    nothingToPause: 'Nothing to pause.',
    nothingToResume: 'Nothing to resume.',
    welcome:
      'Welcome to SinaStack. Join a match with /join in the group chat, then answer each stage here in DM.',
    languageSaved: 'Language selected.',
  },
};

/** Look up one string, calling it when it is a template function. */
function t(lang, key, ...args) {
  const dict = strings[normalizeLang(lang)];
  const value = dict[key];
  if (typeof value === 'function') return value(...args);
  if (value === undefined) return key;
  return value;
}

module.exports = { DEFAULT_LANG, LANGS, normalizeLang, strings, t };
