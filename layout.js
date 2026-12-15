const { patternDataUri } = require("./pattern");
const db = require("./db");
const mode = require("./mode");
const PATTERN = patternDataUri();
const crypto = require("crypto");
// ---- תמונות כקבצים (2026-11-01): כל תמונה מוגשת פעם אחת מ-/img/<hash>.<סיומת> עם מטמון דפדפן קבוע (ר' route ב-server.js)
// במקום להיות מוטמעת כ-base64 בתוך ה-HTML. ה-hash הוא של התוכן, ולכן החלפת תמונה = כתובת חדשה. ----
const IMG_CACHE = new Map(); // hash -> { type, buf }
const IMG_URI_META = new Map(); // dataUri -> { h, ext }
const IMG_EXT = { "image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/svg+xml": "svg" };
function imgSrc(uri) {
  if (typeof uri !== "string" || !uri) return null;
  if (!uri.startsWith("data:image/")) return uri; // כבר כתובת רגילה (למשל /uploads/..)
  let meta = IMG_URI_META.get(uri);
  if (!meta) {
    const m = uri.match(/^data:(image\/[a-z0-9.+-]+);base64,/i);
    if (!m) return null;
    const type = m[1].toLowerCase();
    const ext = IMG_EXT[type];
    if (!ext) return null;
    const buf = Buffer.from(uri.slice(m[0].length), "base64");
    const h = crypto.createHash("sha1").update(buf).digest("hex");
    if (IMG_URI_META.size > 4000) { IMG_URI_META.clear(); IMG_CACHE.clear(); }
    meta = { h, ext };
    IMG_URI_META.set(uri, meta);
    IMG_CACHE.set(h, { type, buf });
  }
  if (!IMG_CACHE.has(meta.h)) { // אחרי ניקוי חלקי - טוענים מחדש
    const m = uri.match(/^data:(image\/[a-z0-9.+-]+);base64,/i);
    IMG_CACHE.set(meta.h, { type: m[1].toLowerCase(), buf: Buffer.from(uri.slice(m[0].length), "base64") });
  }
  return `/img/${meta.h}.${meta.ext}`;
}

// Public VAPID key for Web Push subscription (safe to expose client-side - it's the PUBLIC
// half of the keypair). Set VAPID_PUBLIC_KEY in Render alongside VAPID_PRIVATE_KEY (server.js);
// until both are set, push notifications quietly stay disabled and the app falls back to email.
const VAPID_PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY || "";

// Shared with server.js (categoryIcon) AND with the client-side join-preview script below,
// so a category's icon is defined in exactly one place instead of drifting between the
// server-rendered card and the live JS preview.
const CATEGORY_ICONS = {
  "יופי וטיפוח": "💄",
  "בריאות ורפואה משלימה": "🌿",
  "אימון גופני ובריאות": "🏋️‍♀️",
  "ליווי נפשי ואימון אישי (קואצ'ינג)": "🧠",
  "הריון, לידה והורות": "🤰",
  "חינוך, הוראה והעשרה": "📚",
  "טיפול בילדים ומשפחה": "🧸",
  "עיצוב ואמנות": "🎨",
  "צילום ווידאו": "📷",
  "אופנה, סטייליניג ותפירה": "👗",
  "שיווק דיגיטלי ורשתות חברתיות": "📱",
  "ייעוץ עסקי וניהול": "💼",
  "משפטים, ראיית חשבון וייעוץ פיננסי": "⚖️",
  "טכנולוגיה ופיתוח": "💻",
  "אירועים ושמחות": "🎉",
  "מזון, אפייה ותזונה": "🧁",
  "בית, גינון וארגון הבית": "🌸",
  "תרגום, כתיבה ועריכה": "✍️",
};
function categoryIcon(name) { return CATEGORY_ICONS[name] || "✨"; }

function esc(s) {
  if (s === undefined || s === null) return "";
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function flashHtml(query) {
  if (!query) return "";
  const params = new URLSearchParams(query);
  const ok = params.get("ok");
  const err = params.get("err");
  if (ok) return `<div class="flash flash-ok">${esc(decodeURIComponent(ok))}</div>`;
  if (err) return `<div class="flash flash-err">${esc(decodeURIComponent(err))}</div>`;
  return "";
}

// Unread direct-message count for the current session - customers see unread replies
// from freelancers, freelancers see unread messages from customers.
function unreadChatCount(session) {
  if (!session) return 0;
  const d = db.load();
  const chats = d.chatMessages || [];
  if (session.role === "customer") {
    return chats.filter((m) => m.customerId === session.id && m.fromRole === "freelancer" && !m.read).length;
  }
  if (session.role === "freelancer") {
    return chats.filter((m) => m.freelancerId === session.id && m.fromRole === "customer" && !m.read).length;
  }
  return 0;
}

function badge(count) {
  return count > 0 ? `<span class="unread-badge">${count > 9 ? "9+" : count}</span>` : "";
}

// כשעצמאית מחוברת כרגע כלקוחה (ר' "מעבר למצב לקוחה") היא ממשיכה לקבל הודעות/פניות כעצמאית
// (הודעות צ'אט מלקוחות, הודעות מהנהלת SheCan) - אבל כדי לענות להן היא צריכה לעבור בחזרה למצב
// עצמאית (2026-09-02, לפי בקשה מפורשת). זה סופר כמה כאלה ממתינות לה, כדי שהתפריט העליון יוכל
// להראות לה תזכורת + כפתור מעבר מהיר, בלי שהיא תצטרך לגלות את זה בעצמה. מחזיר 0 גם אם אין לה
// בכלל חשבון עצמאית מקושר, וגם אם יש לה אחד אבל הוא עדיין לא אושר.
function linkedFreelancerUnreadCount(session) {
  if (!session || session.role !== "customer") return 0;
  const d = db.load();
  const customer = (d.customers || []).find((c) => c.id === session.id);
  if (!customer) return 0;
  const f = (d.freelancers || []).find((x) => x.email === customer.email && x.status === "approved");
  if (!f) return 0;
  const unreadChats = (d.chatMessages || []).filter((m) => m.freelancerId === f.id && m.fromRole === "customer" && !m.read).length;
  const unreadAdminMessages = (d.adminMessages || []).filter((m) => m.freelancerId === f.id && !m.read).length;
  return unreadChats + unreadAdminMessages;
}

// How many admin-published "system surveys" (d.polls with source:"admin") are new for this
// account since she last visited the arena - i.e. published after her arenaLastSeen timestamp
// (see GET /arena and GET /arena/poll/:id in server.js, which stamp that timestamp) AND
// targeted at her role's audience. Same audience logic as pollVisibleToMe in server.js, kept in
// sync by hand since layout.js can't require server.js (circular require). Freelancer-created
// polls aren't counted here - only Sapir's own system surveys, since those are the ones she'd
// want to make sure get noticed. Anonymous visitors and admin's own session never get a badge.
function arenaUnseenPollCount(session) {
  if (!session || (session.role !== "customer" && session.role !== "freelancer")) return 0;
  const d = db.load();
  const key = `${session.role}:${session.id}`;
  const lastSeen = (d.arenaLastSeen || {})[key];
  const lastSeenAt = lastSeen ? new Date(lastSeen).getTime() : 0;
  const audienceMatches = (p) => p.audience === "both" || p.audience === (session.role === "freelancer" ? "freelancers" : "customers");
  return (d.polls || []).filter((p) => p.source === "admin" && audienceMatches(p) && new Date(p.createdAt).getTime() > lastSeenAt).length;
}

// כמה פריטי "מסירות"/"מכירת יד 2" חדשים עלו (approved) בתגיות שהלקוחה נרשמה אליהן
// (customer.communityNotifyTags), מאז שביקרה לאחרונה באחד מעמודי /community/giveaway
// או /community/sale (ר' d.communityLastSeen, שנחתם ב-GET /community/:type בשרת - אותו
// דפוס בדיוק כמו arenaUnseenPollCount למעלה, רק לפי תגיות מנוי במקום audience). רלוונטי
// רק ללקוחות מחוברות (עצמאיות ואורחות לא נרשמות להתראות קהילה בכלל).
function communityUnseenCount(session) {
  if (!session || session.role !== "customer") return 0;
  const d = db.load();
  const customer = (d.customers || []).find((c) => c.id === session.id);
  if (!customer) return 0;
  const notifyTags = customer.communityNotifyTags || {};
  const lastSeen = (d.communityLastSeen || {})[`customer:${session.id}`];
  const lastSeenAt = lastSeen ? new Date(lastSeen).getTime() : 0;
  return (d.communityListings || []).filter((c) => {
    if (c.status !== "approved") return false;
    if (c.type !== "giveaway" && c.type !== "sale") return false;
    if (!c.tag || !(notifyTags[c.type] || []).includes(c.tag)) return false;
    return new Date(c.createdAt).getTime() > lastSeenAt;
  }).length;
}

// Green version of badge() (vs. the red "unread" one above), used only on the admin's own
// "ניהול" nav link - a quick, always-visible signal that something is waiting on her, without
// needing to actually open /admin to find out. Per explicit request. Shows the EXACT count, not
// capped at "9+" like the customer/freelancer unread badge above - per explicit request
// 2026-08-30, she wants to know precisely how many items are waiting, not just "more than 9".
function pendingBadge(count) {
  return count > 0 ? `<span class="pending-badge">${count}</span>` : "";
}

// Every category of thing that sits in an admin moderation queue somewhere on /admin - kept in
// sync BY HAND with the pending* variables computed in the GET /admin route in server.js (that
// route can't reuse this directly without a circular require, since server.js already requires
// layout.js) - if a new pending-approval category is ever added there, add it here too.
function pendingAdminCount() {
  const d = db.load();
  const pendingFreelancers = d.freelancers.filter((f) => f.status === "pending").length;
  const pendingReviews = d.reviews.filter((r) => r.status === "pending").length;
  const pendingStories = (d.stories || []).filter((s) => s.status === "pending").length;
  const pendingArenaQuestions = (d.arenaQuestions || []).filter((q) => q.status === "pending").length;
  const pendingConsultations = (d.consultations || []).filter((c) => c.status === "pending").length;
  const unreadMessages = (d.contactMessages || []).filter((m) => !m.read).length;
  // Support chat is now multi-message per thread (grouped by voterKey), not single Q&A
  // records - count THREADS that have at least one unread asker message, not raw messages.
  // A thread she closed or moved to "המשך טיפול" no longer counts as "waiting" here either
  // (kept in sync by hand with the identical openSupportMessages logic in GET /admin,
  // server.js - see the comment on this function above).
  const supportByKey = {};
  (d.supportMessages || []).forEach((m) => { (supportByKey[m.voterKey] = supportByKey[m.voterKey] || []).push(m); });
  const supportClosedSet = new Set(d.supportClosed || []);
  const supportSnoozedSet = new Set((d.adminSnoozed || []).map((s) => s.key));
  const openSupportMessages = Object.keys(supportByKey).filter((key) => {
    if (supportClosedSet.has(key) || supportSnoozedSet.has(`support:${key}`)) return false;
    return supportByKey[key].some((m) => m.from === "asker" && !m.read);
  }).length;
  let pendingListings = 0;
  d.freelancers.forEach((f) => (f.additionalListings || []).forEach((l) => { if (l.status === "pending") pendingListings++; }));
  const pendingCommunityListings = (d.communityListings || []).filter((c) => c.status === "pending").length;
  return pendingFreelancers + pendingReviews + pendingStories + pendingArenaQuestions + pendingConsultations + unreadMessages + openSupportMessages + pendingListings + pendingCommunityListings;
}

// "באנר הטבות" נע (נוסף לפי בקשה מפורשת 2026-09-27) - כל עסק מאושר ופעיל עם הטבה מוצג בשורה
// אחת "העסק: <שם> נותנת הטבה של: <ההטבה>", ושם העסק לחיץ למעבר לפרופיל שלו. הסדר מוגרל מחדש
// בכל טעינת עמוד (Fisher-Yates) כדי שלא תמיד אותם עסקים "יזכו" להיות ראשונים בפס - מתוך כוונה
// לתת חשיפה שווה יותר. הרשימה מוכפלת פעם אחת (deals-ticker-content פעמיים) כדי לאפשר לופ אינסופי
// וחלק לגמרי בלי קפיצה כשה-CSS-אנימציה חוזרת להתחלה (טכניקת "seamless marquee" סטנדרטית).
// כולל את כל ההטבות שקיימות (נוסף לפי בקשה מפורשת 2026-09-27, בלי שום סינון לפי עסקאות מאומתות
// - זה תמיד היה כך, ר' hasVerifiedDeal שמשמש רק לתגית הנפרדת) - גם ההטבה הראשית של כל עצמאית
// וגם ההטבות של "תחומים נוספים" שלה (additionalListings, עד 3 לכל עצמאית) שיש להן דף פרופיל
// נפרד משלהן. מהירות התנועה נקבעת לפי מספר הפריטים (לא זמן קבוע) כדי שהיא תישאר קריאה ונוחה
// גם כשמצטרפות עוד ועוד עסקים עם הטבות, ולא תואץ ככל שיש יותר פריטים לדחוס לאותו זמן.
function shuffleArray(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// שם תת-התחום שיוצג בסוגריים קטנות אחרי שם העסק בבאנר (למשל "(איפור כלות)") - נופל חזרה לשם
// התחום הראשי אם לא סומן תת-תחום ספציפי, ולמחרוזת ריקה (בלי סוגריים בכלל) אם גם זה חסר.
// תומך גם במערך תתי-תחום (subcategoryIds, כמו שיש לעצמאית עצמה) וגם בערך יחיד (subcategoryId,
// כמו שיש לליסטינג נוסף).
function tickerSubcatLabel(d, categoryId, subcategoryIdsOrId) {
  const cat = (d.categories || []).find((c) => c.id === categoryId);
  if (!cat) return "";
  const ids = Array.isArray(subcategoryIdsOrId) ? subcategoryIdsOrId : (subcategoryIdsOrId ? [subcategoryIdsOrId] : []);
  const names = ids.map((id) => (((cat.subcategories || []).find((s) => s.id === id)) || {}).name).filter(Boolean);
  return names.join(", ") || cat.name || "";
}

function dealsTickerHtml() {
  const d = db.load();
  const entries = [];
  const NFT = mode.isNetfree();
  d.freelancers.forEach((f) => {
    if (f.status !== "approved" || f.active === false) return;
    if (NFT && !mode.freelancerVisible(f)) return;
    // bannerText/bannerHidden: עריכה ידנית מהאדמין (ר' /admin#banner-management) - כשיש טקסט
    // מותאם לבאנר משתמשים בו במקום ב-dealText המקורי, וכש-bannerHidden מסומן מדלגים על ההטבה
    // הזו לגמרי, בלי לגעת בפרופיל של העצמאית עצמה.
    if ((f.dealText || "").trim() && !f.bannerHidden) {
      entries.push({
        label: f.businessName || f.name,
        subcat: tickerSubcatLabel(d, f.categoryId, f.subcategoryIds),
        dealText: (f.bannerText || "").trim() || f.dealText,
        href: `/freelancer/${f.id}`,
      });
    }
    (f.additionalListings || []).forEach((l) => {
      if (l.status === "approved" && (l.dealText || "").trim() && !l.bannerHidden) {
        entries.push({
          label: l.businessName || f.businessName || f.name,
          subcat: tickerSubcatLabel(d, l.categoryId, l.subcategoryId),
          dealText: (l.bannerText || "").trim() || l.dealText,
          href: `/freelancer/${f.id}/listing/${l.id}`,
        });
      }
    });
  });
  if (!entries.length) return "";
  // המפריד בין ההטבות - לפי בקשה מפורשת, כשיש לוגו מותאם מועלה (ר' settings.siteLogoDataUri,
  // אותו לוגו בדיוק כמו בסרגל העליון) מציגים אותו מוקטן במקום הנקודה "•"; בלי לוגו מועלה
  // (ברירת המחדל) נשארים עם הנקודה הרגילה, כדי שהבאנר לעולם לא יישאר בלי מפריד כלשהו.
  const tickerLogo = NFT ? d.settings.netfreeLogoDataUri : d.settings.siteLogoDataUri;
  const tickerSep = tickerLogo
    ? `<span class="deals-ticker-sep deals-ticker-sep-logo"><img src="${tickerLogo}" alt="" /></span>`
    : `<span class="deals-ticker-sep">•</span>`;
  // כשיש מעט מדי הטבות כדי למלא את רוחב המסך, הבאנר היה משאיר "חור" ריק בזמן שהוא רץ (רואים
  // רגע של רקע ריק לפני שהוא חוזר ללופ). כדי למנוע את זה, חוזרים על הרשימה המלאה כמה "סיבובים"
  // ברצף - כל סיבוב בסדר רנדומלי חדש משלו - עד שיש מספיק פריטים כדי למלא גם מסכים רחבים.
  // מכיוון שכל סיבוב מכיל את כל העסקים בלי יוצא מן הכלל, לכל עצמאית תמיד יוצא בדיוק אותו מספר
  // הופעות כמו לכל האחרות - זה מה ששומר על ייצוג שווה בין כל העסקים בבאנר, גם עם ריפוד.
  const MIN_ITEMS = 16;
  const rounds = Math.max(1, Math.ceil(MIN_ITEMS / entries.length));
  let padded = [];
  for (let r = 0; r < rounds; r++) padded = padded.concat(shuffleArray(entries));
  const itemsHtml = padded.map((e) => `<span class="deals-ticker-item">העסק: <a href="${e.href}">${esc(e.label)}</a>${e.subcat ? ` <span class="deals-ticker-subcat">(${esc(e.subcat)})</span>` : ""} נותנת הטבה של: ${esc(e.dealText)}</span>${tickerSep}`).join("");
  // קצב איטי ונוח לקריאה (כ-16 שניות לפריט, מינימום 50 שניות ללופ שלם) - לא זמן קבוע לכל האתר,
  // כדי שהמהירות בפועל (כמה זמן כל פריט "נשאר על המסך") תישאר דומה גם כשמצטרפות עוד עצמאיות
  // וגם כשהרשימה מרופדת בסיבובים נוספים.
  const durationSeconds = Math.max(50, padded.length * 16);
  return `
  <div class="deals-ticker-wrap" aria-label="הטבות מהעסקים באתר">
    <div class="deals-ticker-label">הטבות<br>שיקן<br>בלעדיות</div>
    <div class="deals-ticker-scroll">
    <div class="deals-ticker-track" style="animation-duration:${durationSeconds}s;">
      <div class="deals-ticker-content">${itemsHtml}</div>
      <div class="deals-ticker-content" aria-hidden="true">${itemsHtml}</div>
    </div>
    </div>
  </div>`;
}

function netfreeNav(session, opts) {
  opts = opts || {};
  const d = db.load();
  const settings = d.settings;
  const brand = mode.brandName();
  // הצטרפות/הרשמה/אזור אישי בנטפרי (נפתחו לפי בקשה מפורשת; ניתנים לכיבוי בהגדרות נטפרי בניהול).
  const accountsOn = mode.accountsEnabled();
  let accountLinks = `<a class="nav-link" href="/login">אזור אישי</a><a class="nav-btn" href="/signup">הרשמה כלקוחה</a>`;
  if (session && session.role === "customer") {
    const c = d.customers.find((x) => x.id === session.id);
    accountLinks = `<a class="nav-link" href="/account" title="אזור אישי">${c ? esc(c.name) : "האזור שלי"}</a><a class="nav-link" href="/logout">🚪 התנתקות</a>`;
  } else if (session && session.role === "freelancer") {
    accountLinks = `<a class="nav-link" href="/freelancer-dashboard" title="אזור אישי">האזור שלי</a><a class="nav-link" href="/logout">🚪 התנתקות</a>`;
  } else if (session) {
    accountLinks = `<a class="nav-link" href="/logout">🚪 התנתקות</a>`;
  }
  const logo = settings.netfreeLogoDataUri
    ? `<img src="${esc(settings.netfreeLogoDataUri)}" alt="${esc(brand)}" class="brand-logo" />`
    : `<span style="font-weight:800;font-size:22px;color:var(--dark);">${esc(brand)}</span>`;
  return `
  ${opts.home && settings.netfreeTopBannerDataUri ? `<div class="top-banner-wrap"><a href="/" aria-label="חזרה לדף הבית"><img src="${esc(settings.netfreeTopBannerDataUri)}" alt="${esc(brand)}" class="top-banner" /></a></div>` : ""}
  <div class="site-header-sticky">
    <header class="site-header" role="banner">
      <div class="container header-inner nf-header">
        <a href="/" class="brand">${logo}</a>
        <nav class="main-nav" dir="rtl" aria-label="ניווט ראשי">
          <a class="nav-link" href="/">דף הבית</a>
          <a class="nav-link" href="/search"><span>חיפוש</span><span aria-hidden="true" style="color:var(--rose-dark);">🔍</span></a>
          <a class="nav-link" href="/deals">הטבות</a>
          <a class="nav-link" href="/about">אודות</a>
          ${accountsOn ? `<a class="nav-link nav-link-cta" href="/join">📣 פרסמי את העסק שלך</a>` : ""}
        </nav>
        ${accountsOn ? `<nav class="nav-side" dir="rtl" aria-label="חשבון">${accountLinks}</nav>` : ""}
      </div>
    </header>
  </div>`;
}

function netfreeFooter() {
  const d = db.load();
  const brand = mode.brandName();
  const mail = (d.settings.netfreeContactEmail || "").trim();
  return `
  <footer class="site-footer" role="contentinfo">
    <div class="container footer-inner">
      <div>${esc(brand)}</div>
      <nav class="footer-links" aria-label="קישורי תחתית"><a href="/about">אודות</a> · <a href="/terms">תקנון</a> · <a href="/privacy">מדיניות פרטיות</a> · <a href="/accessibility">הצהרת נגישות</a>${mail ? ` · <a href="mailto:${esc(mail)}">${esc(mail)}</a>` : ""}</nav>
    </div>
  </footer>`;
}

// ===== (update166) עמודת האפשרויות בעיגולים (בצד ימין, נגללת) =====
const RAIL_ICONS = {
  home: '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  gift: '<rect x="3" y="9" width="18" height="12" rx="2"/><path d="M12 9v12M3 13.5h18"/><path d="M12 9c-1.5-4-6-4-6-1.5S10 9 12 9zM12 9c1.5-4 6-4 6-1.5S14 9 12 9z"/>',
  people: '<circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.6 2.7-6 6-6s6 2.4 6 6"/><circle cx="17" cy="9" r="2.5"/><path d="M16.5 14.2c2.6.2 4.5 2.2 4.5 5"/>',
  chat: '<path d="M4 5h16a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 20 16h-9l-5 4v-4H4a1.5 1.5 0 0 1-1.5-1.5v-8A1.5 1.5 0 0 1 4 5z"/><path d="M8 10h.01M12 10h.01M16 10h.01"/>',
  book: '<path d="M12 6c-2-1.5-5-2-8-2v14c3 0 6 .5 8 2 2-1.5 5-2 8-2V4c-3 0-6 .5-8 2z"/><path d="M12 6v14"/>',
  riddle: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.6 2.2c-.7.4-1.1.9-1.1 1.8"/><path d="M12 17h.01"/>',
  star: '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>',
  scissors: '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><path d="M8 7.5L20 17M8 16.5L20 7"/>',
  jobs: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M3 13h18"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5h.01"/>',
  support: '<path d="M4 14v-2a8 8 0 0 1 16 0v2"/><rect x="3" y="14" width="4" height="6" rx="1.5"/><rect x="17" y="14" width="4" height="6" rx="1.5"/>',
  a11y: '<circle cx="12" cy="5" r="1.8"/><path d="M5 8.5l7 1.5 7-1.5M12 10v5l-3 5M12 15l3 5"/>',
  heart: '<path d="M12 21s-7-4.6-9.2-9.1C1.2 8.6 3 5 6.3 5c2 0 3.4 1.2 4.2 2.6h3C14.3 6.2 15.7 5 17.7 5 21 5 22.8 8.6 21.2 11.9 19 16.4 12 21 12 21z"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/>',
  megaphone: '<path d="M3 10v4h3.2l8 4V6l-8 4z"/><path d="M17.5 9a4.2 4.2 0 0 1 0 6"/>',
};
function railIcon(name, size) {
  return `<svg width="${size || 30}" height="${size || 30}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${RAIL_ICONS[name] || ""}</svg>`;
}
// variant "rail" = עמודה אנכית בצד ימין (דסקטופ רחב); "row" = שורת עיגולים בדף הבית (מסכים צרים)
function railItems(d, variant) {
  const pluralName = esc(((d.settings && d.settings.influencersPageName) || "").trim() || "SheCan Muses");
  const all = [
    { href: "/", label: "דף הבית", icon: "home", rail: true },
    { href: "/search", label: "חיפוש", icon: "search", rail: true, rowHref: "#search", rowId: "scCircSearch" },
    { href: "/deals", label: "הטבות", icon: "gift", rail: true, row: true },
    { href: "/community", label: "קהילה", icon: "people", rail: true, row: true },
    { href: "/arena", label: "הזירה", icon: "chat", rail: true, row: true },
    { href: "/stories", label: "סיפור השבוע", icon: "book", rail: true, row: true, rowHref: "__story__" },
    { href: "/riddle", label: "החידה השבועית", icon: "riddle", rail: true, row: true },
    { href: "/influencers", label: pluralName, icon: "star", rail: true },
    { href: "/jobs", label: "דרושות", icon: "jobs", rail: true, row: true },
    { href: "/about", label: "מי אנחנו", icon: "info", rail: true },
    { href: "/support", label: "תמיכה", icon: "support", rail: true },
  ];
  return all;
}
function railHtml(d) {
  const items = railItems(d, "rail").filter((x) => x.rail).map((x) =>
    `<a class="sc-rail-c" href="${x.href}" data-rail="${x.href}"><span class="sc-rail-ring">${railIcon(x.icon, 28)}</span><span class="sc-rail-label">${x.label}</span></a>`).join("");
  return `<nav class="sc-rail" aria-label="אפשרויות האתר">${items}<button type="button" class="sc-rail-c sc-rail-btn" onclick="scA11yTogglePanel()"><span class="sc-rail-ring">${railIcon("a11y", 28)}</span><span class="sc-rail-label">עזרה ונגישות</span></button><script>(function(){var p=location.pathname;[].forEach.call(document.querySelectorAll(".sc-rail-c[data-rail]"),function(a){var h=a.getAttribute("data-rail");if(h===p||(h!=="/"&&p.indexOf(h)===0))a.classList.add("active");});})();</script></nav>`;
}
// שורת העיגולים בדף הבית (למסכים שבהם העמודה הצדדית לא נכנסת)
function homeCirclesHtml(d, storyHref) {
  const nfOk = (x) => !mode.isNetfree() || ["/search", "/deals"].includes(x.href) || (mode.extraPagesEnabled() && ["/jobs", "/stories"].includes(x.href));
  return railItems(d, "row").filter((x) => (x.row || x.rowId) && nfOk(x)).map((x) => {
    const href = x.rowHref === "__story__" ? (storyHref || "/stories") : (x.rowHref || x.href);
    return `<a class="sc-h3-c" href="${href}"${x.rowId ? ` id="${x.rowId}"` : ""}><span class="sc-h3-ring">${railIcon(x.icon, 38)}</span><span class="sc-h3-clabel">${x.label}</span></a>`;
  }).join("");
}

// update168: הלוגו של SheCan (חתוך, רקע שקוף) - מוצג בכותרת כשלא הועלה לוגו אחר דרך הניהול (siteLogoDataUri)
const DEFAULT_SITE_LOGO = "data:image/png;base64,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";
const NF_AMATIC_FONT_CSS = "@font-face{font-family:'Amatic SC';font-style:normal;font-weight:400;font-display:swap;src:url(data:font/woff2;base64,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) format('woff2');unicode-range:U+0590-05FF,U+200C-2010,U+20AA,U+25CC,U+FB1D-FB4F;}";
const DEFAULT_SITE_LOGO_M = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAArwAAAEMCAMAAAARRpWZAAAAwFBMVEWPUltyT2+aZCeBYVgAf38A//9bWziCYld/YFW0Hx//fwA/fz9VqlWNa2CqVaoAAAB7XVN7XVOCYlh7W1d/f397XFT/AAB7XVN7XVN7XVN7XVN9YlZ+YFVVVVV7ZFN+Pj6qVVV/AAB/fwD//wB/fz+KWViHY1L///98YFN7YFRtZWWWZmZvSUmEYll/XDx/AH//AP9mZjN9YFV6elX/f38/Pz+CYViqqlUA/wB+YFWCXFWPc1gAAP91OnVVVQAAfwB44nFHAAAAQHRSTlMKCQVSAgEHm5QDAgQD/wMA+3L+EAIzAbDRkEwt/gMSBAMCAgEEDBIBdUsHBQgmCAIBBdYHAgTYAwGwKAkBBAMCF9+MIwAAMQJJREFUeNrtnYd64ziyqL3phJsgkiCYKVKUrZbsdsfZmZ3ZPfv+b3ULGUwSsxNqv53utiWCAH4UCoVC4Q6tLqQ8HA6YICtWlpU72wRWLLx9kvsxFc+2tZW3Bi+Og12627kOto1t5U3BSwDeMHV3rhs9otI2t5U3p3mpOL/axrbyxuDNJLzWbLDyZjVvZhvbylvVvBZeKxZeK1YsvFYsvBZeKxZeK1YsvFYsvBZeKxZeC68VC68VKxZeKxZeC68VC68VKxZeKxZeC68VC6+F14qF14oVC68VC6+F14qF14oVC68VC6+F14qF18JrxcJrxYqF14qF18JrxcJrxYqF14qF18JrxcJr4bVi4bVixcJrxcJr4bVi4bVixcJrxcJr4bVi4bXwWrHwWrFi4bVi4bXwWrHwWrFi4bVi4bXwWrHwWnitWHitWLHwWvnA8BL5J9kAXlkI0eW+PyFofpOOK3DzEl+d5iWTeRoMb61tyftraYJag5KsOUr5w812JO9NL/TBSzBG6LfCe849EPqPkv5nFXgrjGmTlvsfXp4/eY8XL2MvgJdqaHKoyASpqoVeoFJVIXvPy737+4fH4sDfbLlaNrpPPhb/8C6ed//s4V9okUObFVdj9MdhOx1QEQXiXf/k9ocfx47jRBH8Jz4/sF4ga2neHArjpYE4ceLhdzbXPXj+Z17HiLdoHPv+A16jqK/8D8/zfbNEVuSjGE5Lluf73uvRvCRDOcDkREEYhhQ8+COIYvqOh9F64iq8GB8QZm3MC2Ol0QIDCnCS5xmUOLuO0IuJN1p8eK/8YW7ZJ4wK74GqASAoCMwWDaCSDm1V6Hp8Oi3UoSfooWfPN0vciRJDWiIUmINmIPh0tSfhCZ5/tx8Gr+P4j9U2vHo57Rfvmub1YmBp15AwcHw02mi6pXm92AnCVlmstWlTe2immUZYZQLWj6MlcubpFMIrGHVWUFYzcnhnLGCksHkKJ7T3ekvkzUqu6d8Keay56IsNeCk/2gX+FuRWvC/hxTz27i14MajCOAp3qZvW6pym7o63c1kuAm+VoR+gH+gogbLSemm0uJQ3NJSIZ2nfJOpH55ZAp0xHCv8vag05soJp6+nwMxeqCVohTignuJppWhNWIK1vb4muK/ilGr9nWsPID13KOUCCbxMF8KaBf0Hl2vBi0ZduwN+rrXkL/1pnh1T7lsto3oc4GIBV6CTsvaebZNHuBeAlmGndYGBBVC9ks30Bme8Eg6vmxHkvJAzedBC8ooGDM16dXgrvLu2DtyxZ9aXSVSM3VQMX3hKm8nIuvBhVCdXvrpt2NayhM9yUmis5KvCbghdTs5HqwFoF055iUqF/vekmfoYqruXrLZp2NuqOKWA+rWVknualUxtrKnj7bG14eV92wgtM+oFZV2riU2sxrFV9lCHYCS9GR2My5xMcX8KIRQb/qWYo9t6U5uXoBjUDQdjxso7CKK2hFka+UNmTCqzNmLLAUBcYqrbW9aNeJDxT83J4d2H8tDK9DN4ezYvRAzS4rBu1i2BpCou7hC5dqeWm2ngESx3wkgPKac+mQjfwVTCUlSQJ8+/wpbK2KZha8vcTbYdka3hhHf/MbfnaKgn8jWdwodAWharG3InF9ILWklDN5/HV/A2jRyjQfFLIS2St6stGZb5I871S0Zd4CXiZoj68ELwYkOoF1PM/GQZqkAzu0za8BNbDUc2JcfbuSYd/y6mZxFGSTxvYUvOGE9wNTj6lib80bF220O169wKatbHCCM75WAs/o8Z12HAMnb3Hbrfh2WmsNKLk0mjYifAONTNWsHkx8hxhZsI0zbyPQFR1Op34RqMHJlUoB2zgf50Kb6aXMXTgO+dENjPsaZ1ocQLk4oGvnF21wvBQMR3ekE4jowSUZH6c4ovUC1Fw0VBXgufpCIPqhE+Vcivge9qugbLKmC58HIUA5gWmou+YSz7JterBrECi8U2SWruyhl0EXr6cfwF4GbuuNr0aw7+k84Gnzbho6HzahDcztAQ1Bgq+WdH6Hl+5HBPDcpw4sAW8wWULVyQmhe+EptI9e+IXfS4J5lY3/bLBeUQ9D2ifOIYlEAivMTp1zuCEb4Y8mdMaQOrXxstkeBkX64VP9MELvnzZ5mHs/Yqy1ksf4Ee5fs+hq7YGvD/BNgkN/Y6hpL72wfQ3D/45UEoCmgZPhtfDRzxaRjfv17McbdQvzmYwkl15Dqa7jLAlFhu6MByOAOics15jQ5MmOb4RFwK/LNlEas5qoO0PS8ALczJezfDthRfHoasWjT1SagMyDeNh1nkdXqrfQ6XfDze3zwinT5krkXfCk+FdP3yETyuumle8YUErrEp5rKxfF0ZpPmiYFvA1cyXdnjJ79HXFJ1LVsLQ78RLwUnorvCm8lfKRXXXXHbB2PIXJoOatwYulfqc6AkzdAZoNH9GFGsmu0r3/frXwQvUkgHRe8QDA47B+xHuMwPqNDFU4hJufer50qcGZ/4L2A8HBBdv/M2Y1vR6eBS+8Ol5p2dYNLznJxRodgddiREp0L1/VeR4ytRnwwqdzaVeP3AyXXmHQvckXPA3efGV4IZ5J08eVIBnnqkWJ060Ke7+i2pOaKFOM+kTDHyVyw2IevEBvvg693fCW6PdArImebmyfZepdg/PTGM1bwByn9ETkk3L4Qr5AGGbHVLleD68SXj0rMfRw197V9QecQBdG0gi4TS8E/0VqzRU/HEfvQlYFqbxEufYjWeD47eGUfjoK1atnq9DbYzZ4ohWi+5s9jJWFEQ3ZDzTgxUjY1UwtHdBYd5DUvf64TfSN4P2CFHigBTN0mhaFpvfJwtgj14e0LJAaYc/TIsIPSADBZzU+4CbB6wa+diOB7i22gRe8jlyvQfkDXhY+zeYqN/QHvKGCF6P/IxqbtslYfwo2dq6jcR6zTeAlekzz+k3TPBgbnsTrphXWehc++WUqLDijtofar2B6YRq8kVeo6TF0jmCQbwEvqQox+Aa9bIUS0U3xGLPBk+qdNsmXCS+eCTqgTZ9I9crgLbXlF8QPM+KrKL2iNyL/us3gKI3pkxnTNFtFp6YvcrzNy+DN0b3Wvc4KurcL3q8Sq8gfdlDih3hHeF0yGN49NxrSsYpTH6pCsmmCOHtl8B5oE6bKZTrH4Psp3xgU7+kqceaGUTnPSeKo9TANGZwGLzQwMbapneWDzDpt3kIAFg99Ri53XJ9vf1jCK6dVmJqmQYTLJzktBWP43wDeUk/hgT93qQ2bmfSVA/+h/6gZNvZ6qLYkM6HIVTCGc6G2y0R4v6Hns17//WnpVVsnvHzgURt20KGlqvw3m7HSnXO7o7AaGI405P46+d3FM9JRUZkbwEv+MF2AZH4nQdTd+fp56LOa6ReoF+htuR4OY/S3YqrZgI2gWqrFv+C14SWyvGBg2BYsTmJhlQ2GN3UeAjZA4mNZTt/AkgoujE+vB94KZWdl0PzzUC6y23FVgRNp/7swjPEChODDo9S9QZJNtnlhd+J00c7uKEHrwysMFWfohEfEOKUzRTHQ5g34NDcvaI4u6fkiJXh4PfAScfCAjqlHtIGUep8TfJsLWZZfJb10ncj8SVPgZQ0e6F3uL38lq8MrPVjlKCCoa20ovDxsalJkjdlre7kTeD6+GnilGmRL7KX66YoZS8g9dzRMXvx2NS3JYrFzD07q+PtkeEl20jsty54qbsML4bPcCKDb6WSgqhGuQYhv2A+Ed8eNhq+HuUouGhmTuTa8WDsagN3VT9CylauyUvzl/FGl8jnAUyebDfWtRojwgFPFeAt4z8NXQTnzDAKMN9/MhJd6CbLZM2YgSMEDs+msrXnxWRgN0TbsAmXSPPUfF10RPQnPsZPNgrfmx6MhkuV68JaIL5WDZHi0wS88iHTAES8T3jDO57+/DAwa4mTeAF6stmygMTZJ40pyaTTANla57EaLWMp4/vc58PLZSO3Z3C3V8G14Kwov07z+iCnIY1nFBth4Jrwi0ck82csVYDLwYavCW6IfvPWooxGjTQ5rxHq04FWSKYfxrAWb3P9TMUOXhUZ1B7xEwTuiKX7xkt8hA9gvI+BNBxgZg9I3CXvbeXgNNi/2A2E03OFtjAbhLgSb7ZEs7TYRbRsEPE5sMrxmBCGbcMu14Y1ztF5mdOreWmR5cZCOqSB5eXj1/Bgk2yS0pD5YbvRHzytUyDeTTcyAF3TtDxWcTL0wh3Vs3krYvHSAkDEZYPGQ3FqG2RAtEqOcKas3HpaceU14CeILf5hVyo2Sscq10Oi45oEnn8Nl4KWWQy1MZy14eYhj+GmN7tXwBvHTMrzkn0K+Xhl23GRFeCtI07KTZ5PLTZL0H4Q3Njz/gVYKMFoGXrrdpkdClH9ZfZMCrwhvtNQhMrkpED2/NLzqVcIYb2I1VOgS7eQW4wrrw6r8WxwuBK9xguBWfOcC28PRuvA6C3Wv2iIZmLdnPXilxct2usg2G8OfRXM6a21E69Ruc+GlwZWa3uAzXjEwh2727leDl/oayqXUDx9tNJKAvCS8hVg8ubt4IzeZioSM/NUXhPPhZVOTdvief1sFXq4/wjW87ErzLucHhTOgys55Uc1L9yZX8rje8AbQI45r6fZLtFsOXlOT01DnteJ5WSAyWQ3e5YwSSO3Bt4iHhX2sBm+lDzblaJs71Qg3mNwgX2s3j5DMcHHNh5eoyYIOuT0qFz89LAN6/WI1zRs6+YLwCmjOL6t5ZaYlGETVNj5eL1rS63jD17uM5kU1eu+XP/ou28S5LN4mCt54sTUNFis2CN4bctXVWvDK01DjznUsZDU8oDXtanGycxl4Ie2z4fC9m3U4tQ3vCVdyNvIXP/KpgtFjb8EdUunpfUl4C7nQ3W65lumTrxvs4S2leUtzqxj042HRo+9yn4gugcg6sR7pgmHJBN2fBbzZgDPw62le0cnbLdckBHG2csjlovDS6KXaqWK8pNmgPKd0FUsOq8AL51VOC25iBjImEL8YvJn0NUT+glUbZDWsPFqEFbkYvHQ8xIGxVYyXtHl1uhcILTuUq8C75A7IXu6xPQ4AciV4MQ2G3NLXACK3hvN1I4f/JFJ5LgYv0PubDvmZrHv78vNmjpGgcg2bN1oyw+hXAeSgja2V4K3Ug5NtrAaC5KHtYGV4S6FwloOXbrYZGf0mbm33wEvUeQCXZitaMMjEgLdcfA/zBeEl6EnW7H6brWE4Ye/wqyvmLHqGDst0WXiNDAvTff59mhdjtSsIORwxWuxmAZXu6XE5eIkMyH5BeHWOJGerExTavb22a+6bszy8/MB+Oiees/82oKNx109ML3ivqkXh3a+wtRV5L7ZJoZ3NzjZH1+g5B1ETf7/2MJl7DKj7cL2xVRwl2YLwlnDxXZg2bjc6zb+K3MjPu6QzxxkPr4f+ZwU96KbxRvAqZ0Pkb3BaY3l469HCwy9DG3YP27NxBxO9yIbeiXSoynmRjOvA+4czvBvVVVbV/5BypKAryRxz7g0NN9yiCIYbS68RXmMvl9+WeFjs4mxSXWr3KFJ+9fV+s+HNloT33pHJsMgIzYsW3V9L+MnLDbcoZFqu4/rwBrtV4DUyOqTheeyy7dqt7yeIHY7kxUj0guVQ3AkM3V4dyGuE1x8OL9yAGY8W/5drsbzuC+2vbXDIcyV4jVpMuCf+GrygxUsvNu97lnc+08v+6HfJG4aX3oA+VoL+AmQa0Os5oNGyCW0kvGRtpxyb3VeB9wB9pwIdRureq/DyG7KNm993/E5cpoGp/p2QgHtVeIMx8C5767vSvNttDj9+2ghesiK8cKODQe+4zbZb8MLPLknjInJpAed/+oJGJ+FeF97PHwnefCuzgfDTFOvAC7r3W+1MPFlO88KcUcLNiFGwa5gPwn4Yu3uxNrzoo8AL6vDTRvCKcbISvLT7jFPFyYJmg9gaVheRp/pWZnmn+Ki129pmwwvDm24Jr9C8Z7TN2nAteGmgw3nKmfgB8NK9YsgPAOo3diJ6tbKbpqb54I8KfXjj8CY3Ne923gZlNqwfSvGwKrz0lKd5LvOfg6+4HwAvMx7YAPyd8huEobmAG3an8+uDN4jGS38UwQvAK70NTvHGNS/Tfia93rAg8qHw0mvB6e89z8sTn7p/XaV+wzFntl4NvIF//+A9DJc8h6rnr2qTYsVD3hvDC6u2g++oMJ34MGgyHw6vuJlWbu4wA0JdUuR/HXpc6PXAu/QO22cB72bbw/8hd9i8lfOiiVSna8JL5d7YrhgUoTwOXmb/ZvuCamDq/1Xad/iJtFcE7+mIx8rhtubdLrZBrnI2gDeP1oe3EpdD8EYsBnx5NLwqih95iRMYUZPPb0/zLhkS+ROOKbovFJjzsHJBh03gNbeKoaj72wfXJ8JL0/HCFs+93jymV7eWbwrepeN5eZrgDQ++q5DIz+gNxzY00kjqe+Ifb1oOU+EV2vde774NXKi8X3hlhsjtgtH9zYLRWTK49TWvkY+EFVasBi9YKRgZJ/CHXcfzfuHN1TGgbeBVFyEtlKX7OrzuFvBCyxFF7+0bWGfBC9ZQhv6IpYPOGbJEfK/wEhVeG+03YRf28Y4OD3//tPKFb+scA+q1HMxzmdmK8DLvmS+voxkS0/Ve4UXoX/r08EZH3yt5ejhfu8TN4KVfMe6Jv64OZ8NLIxv0Fct//rjwnnTeBkzeVd6Girp5043ghctoj7+rU8XXw3Tmw8ty96jUZjeBeLfwYnrbqWwFsm3GHH9leGW28S3gReSLThoC+jD7bU14jUOggTf41vf3ZzZgqQijZCt4Za6ylXP0FMtnzLmxDwZ95Ortr3JFeH87GCoAf2B4Nw/NkcEszr9WHS4i7eJW8Ip8JHL7y3/o66gl4OXvK682JB8V3kLeMx2+n+tUhB8l2Bhekpn3xMffeh60ELzKTeR/XHjlMW4XbjOs0MaZ0fM18/P64cbwUlP0QQxMGnpw35djfQl4sRycIfjLyQeFl0COoWB44h60RMzBXaSyhK6Wao/s42Uzow9E6qJ0b9898cvAS8hTNDDX6vuFl07jkWpstMke215Yo6s6y5Jot7nmZQrxk3mquFwN3oO4Kf52ssp3DS9yduvfEWHqDCxXyslq8BIchy8BL2SSe7hxiVZ3Wn8qIycwXkN6IdjHhTeDuzzSgV6Xpf0N3mrLtftlLxEcFS6ik/93rUkXWrDJXTb6mJ8fFl6s7wM6kG1cvUehFumSfK3lWvBC8EL/ZOZN27gcAO/jDzip9oBHhucFwy6/es/wGsE5CdpoyeYFK18jqHOJbQ4vZLT55gdGAurb8N7HjvMJ0jnhUd3GrXr35oT5rm3ek77A1dsIXqyvzMOrKF6t+7aHl3quEuNU8bGeZLYFL536WFK5UWXLwGg3PH9FH3jBBjupKsFDibYJzgmU1bu8pfIVwi53LwgvVKk0kv/HNzSv3OR0R0V7iPOlUL9bttf7hldavXCT7FbROQ/qyrwvKyherG89eRF4TVcdD7svr8B7mnQznQFv8aE1r/LoBzH5gjbx9cqbbxa92a6+WgvDF4S3Mm97reHVBW803nVI5GPC5MPusNVuz2Yx6duI3GWjR2CX3jMUaj2KNgtGv35XcUo3wsteeOXNOumoODtl835obwOPKZHBzedvG/l65bQa+kvXiHcWuK398AXhZQ5f80x82QevuiAJjnB/Gd2C7s2I3ncPrzh2wJYXW6zZqENAGw5olbP1uf/9JeGl6dNr23xlr6tMpcDKhjd+ic5qkwJ/aHjNe5u9TfbZSO1i62zBVs35MIRWfVnNS9/li3Gq+EGkNO+AVx0kHN67RG0P3zx9+O7hPWgLLdqGXr0Jtux5IB7UkFInXPzC8MKNg4X0CbKocUZvG151J2zgFyMSONjAHGRsSulkAOVC0TH4+gEkbThkZLkhkcpGjXcvDC+9LzMx74k/9GwPe9wrHI5xVd7LnaV7VH10ePWV0OGacbZmdFmulL2PFjq7TAQrcBga5tXvLw2vaFZ9qvjUBe+JKC06uHQsR0Xgf9wzbIZc5BRHFcASujfzfveuXNxYSYXDpz6yRICcOqSBSPHiNi/r5dLM6OBDpTvMBiJOwabBcAtKujKoLW3hpfSGck/osgC9OA6CeJD24Lp3uVjL0PkDTvO+CnjpcsLYKk7oCOsIiZSAx3jcigFcyF+R1bx8oR7qPMnl7HtaA1q3q0lkf4h2pUppPjNYxglH9O1fC7zwKnqrOKJ3CftNeIk86gy5M7NRy7XbWxQfRfMifQIrjB/pamOypQe3gvMmu3HK8l9xODrTd5+CK3QOJLrseTXw8kzBKkznZxteMBySYOCJtIZnc8D7fhB4M32f+bwMOnig561sXOI75+Duk2Q38L+W6DXBC9V80GE6yb4Nb/XbMdrtBmrSWsKcAQcPP4rmLVWQAz/SNu1kBcHmY26g46kbSagnNDtN1fRy4oX+3JvpVF4DvGyQ6iAzuNmnqXkPcBZrsCot0Q855J0nZOFt22dghk52OnhyiQIPSb7d3B3RFzRNj3P4PRJO4wAMnlcHb22KCaOgfQBTX4p183VL9ChwHKanPwy8NR0R0uumymqk91Ync6Hs3g/az9XrmX+isbZ2BR8/qq5X7L4ueFH59cmpX4ZdP4B5OqgkKRD+e7jaYMVZJgOKH5DVvN0+B3rPuAeHucfN30/0vrsR+T7M2EF6sy4ep+5hxn2mdzxpvVu+RnipRyEO++ElZO+Yxj+5lt400Huh5OPeBtQl/41ylTeD7Veg4d2JkZkjnBqxo06ASi/d8ALBvC71UXN2HLl8lZqX9vexRm/j6HtJ93tTtVjuo7c0xkDkvbnbgEqeoWKEjNe9BoCR4z+Ji2huX1WDfCcyLgobHNl+SfTXoMQxt1yxEqWB7T+ZQd+vC17YGqbtmvbAa+zPA2dws3tXYAg2z0UPfdXXA+8DKsv1A76gOFMXJt6Fnugm10JwaLve1b7moxHOttywCCFXx4NHM96ernz/RBMieLlRInyNtJO3vh54oTWIcbiulXQEG2eewXzqgB+hfRyFeq/5jV0iGMZwjf1YGX1pVMlnf1dSQdXvRS6OOtdozMWgtC58M4j9jJRjwnt9R12PR7VvkqObJcbqQkhWokfQq4YX+Mv0VnE7Yw5W2yzM1wPaF2XqGtOMXeAam3ESb+/W9wkyIR0DQVhfVpfSuRza0vPY0dz25bA/PN83QGopwWHH4SEwSNkOuzCAJBy+9ydWYlYrkA6JP8kS097MSq8RXqMjO9M9XXxDZYD2fTR+d4Sb32tpgN4evFMk8MdvlmH055z2Z6qBDADg3Ovy6poXkvM7GbxfxjJQwh5Zbqh7WaLXXvQVjRJT5pM+Nm5Bf53wEnnSoydXmern1KXGA0ybvp/A/88xm9fcqwkoewOkVoDX2wbedAq83POvtWnqwn3jQRQ5DjNEWINSiaFRqQJ01XXkoDGSGXpJaVN4JFWousSEFQcFshJ3tRI7E9qxM2y7gfCKs7gbnCMRaSS74C3LDBZkhsYAky2EuTMMa8oh8MdcPKbgLd4gvLuJ8GZl5Xlw2aKmpN6iAWvV+jihpidYqySbmBc/Y2ad6+46SwwbxXHCwdjNcTsOViaiCYdd+LYZvATdOeGVLJEeXZO5qnqs8eWfE5QDEQejdq7zuNzZ2oMMABgGbzBd88Ihsa/TdaFjzNApiOsaLUnJVn9PmaU6N0U1rNwCw5itlcj/VrNl2LbGtRswBx7K89We7fr32F6o7u2BF2KamKs8Tbu6EprYSZ6+fh3j7MdiQ87By8ErgmDS4Zo3nUhvONVsoBfdopzSxA81XhshKd+QAx2I56iuDL587yWOyD91pTy+qvO9PxOUHXrOyLnikNdwzbsFvPym7Sv5eY+JU1tFGIsA5+xNiKx2qCybA/SLzx466F6R+4R99tNIGV7AdWXILNuwD6eUt2vsLzbj5rzEbgXEziqyjvS96wFrEa29fxyo8Kn4eJNsVwUMLJGa7K7jhib036bjUdsLMXW/TFAOv/56PP66eC2OIAM/Wxz3++ME+fWXJc4A7+8bPoW6RQqOYO9ftEKHpU4df/XypK9EBm7i/W/mRyPXDhwcj8XwvW3o4f+HNhGI/IzlzXd3PbuVOXUGgkRU2KrVzy9j9urre59vVua+fcmibMFHnvC1Pl87sUUbb1fwyH4Ve0BL6SZeYsLcGVrYREKLy+/FTZBvs+/olW0xnzbuejJU8z+/gXfdy737xo9Hn9Qmyye9H/VQMlWWycEgH/OcC5dVHCdJ4uXZvHYdUOI97T4m+XPW8fvrTfayPdwr//T+A12BF9rzZ2bOYzjLMEZWJkoFzZkxeL58A83nedkjls36c5V2PdBt0eb6CX6S/cSYvJdmvbtlQjEhlr9FZnTzpkyyRbOae9HvpxPJIHhXaMwPTzCprDLYRPPOZ/WC9c4aod6BwuJr5U3AW9Py9I/Es01u5W3A61EX24V7b2BzBLzHUZxUttWtvHZ4S/SNhs8EZ0yV7kmcwkidu20SiFux8M5LUZnSkBN+mBCuzeFhnw/Imr1WXrvZoJPIPqDLnsd6rHjvqBULL1r+2AZNraNSrW6U+96KhXep27S8QAQJ09MihW13K/NiA9b3Nugw8FD9zY1+2sa3spzmxd4akqNcI6tPpzgPnvfDs2JlMlgPP7xMwkvDH/3FBTy8cUdIKT2XHa9QnJWPIhCRF/OYSIA34ycN1pAOeCPHipWZEvFUEwzeeLVCWkdWIU0AnMixzW9lnrCzhdRsuIdUAskKAgkDPjUPE0X+SoVZ+TDyGRjyJLxr7lME9ZPkw7MfWrEyyNtA1hE44lfWkybABsWerFWclQ8iFdnCz8tzr6RG6vnChmFbeSvxvCeMYyNXuG1vK28oGP0gL4fVd3dbsfJGTlLALXAi/1CUI2s0WHlbx4B+ZXkix1zLbcXKaznDdnRY1uTCHqCw8tbgxZA6O4Qb520Ur5W3p3lpHkHvn5ZdK28SXitW3iy8xOaIsWI1rxUrFl4rFl4rViy8VqxYeK1YeK1YsfBasWLhtWLFwmvFwmvFioXXihULrxULrxUrFl4rVl4bvM8s0eRbCS6/PMHLPl1sV1t4QZ7C73Bv+Xf/TZzrKZDzd3jbv0c2HbuFF8TbuSn8720cBt6jiL1tYOG18DJ4Wa7ztwMvu0zAwmvhZfCmFl4rFl4LrxULr4XXwmvhtfIh4MUX3BBxvr32D0P4z42/9nyOHpVXn9Qf1/+szH8bj7oGL35svi0eVtiB/rPqO9Jfl6qjModGRUnXC/e8P+n6Oc72x32GcXY8FnjA50VzVZ2VVYWTxrtc6Z2OTsV9jXTAnf2zTH3naF506+Lsweqx2EDzbqbrV0ygjYtjE9f1JxR8HD7FFnuycn33i8Abd10bKHI75fRfze/9kB8iqP41+st6+xi/6Pgn4s8/mr8zyu+EN+i6jc58+qVemHpURgvLe/YT81YLPLIuNHRQ5uX1tzM//qjTYXldTcZ/6vOfVxyMP/twn1IUgEROnNebjpfVTCUrCsu6mlJXQv7zUq/QPeF7PT2St9q/9lGc5+0G70eEf9jnLVUdWdHffF/X16/VdzK8HQI7AQRVJOfXuze24DLEbx9OY/SEHLd+RVBcu0wb84+6MW+IPf84KM+j+AC/KYA+f28+Cj6x74G3U4TVzl9XvO1RwO7wR1XCqx0+dEwk4j3r1x2F0TnXDVyhvNY68CXjmgNRKNx9wPVBcDHHMCmfxGc9dBJNH0dBCNeJKtn9I35ShRUoZu8DL18Y7e6nvPgMwz/kPLTXDRTz0a3uYWjWKHCSvnlUPlx/9pOHdFcSXfud0aiyjDTMazqrykV9/f76fjdRWRTekFYRXi3lXWEOQqimK7oQ14jbpSm81HfHaJ6b8ELGVHgHDm80Gd50ILzwb3fndcIbNp7N6uLu/suTVRffr8HrNuGle9huuwJ7/dOCto7/F96P9TanTYfrDZemxmJaKg22wJZNGejayB+F3fDyGtELGXAnvHGzJ3dRpj5KdO1r1cs662u0Qsbq+6mzvn/X9Z28w9aneY2XcIxXk1qKtuu+oXnZOwU5eb2aN+2BN+h8NvSheHWlua/DqwmLNXUY51wf73J4DKtpZ2mu9qRgadKFRdZSvPTJAk1anabmDfs0r+iezisZpEqqVf4fSjeSuqLT/VPo+hZ6WclJpy+H+Xvdqu/U2IaGGJpXv5qhANSMFonxr5+Qyr4tisHwuhreiD3qKrzdb7sEvKEufGdWJpUUMs2bpnV49XckvJh4ElS11i7EsINXyQSYvByjODUdZy3DYd8YYCI/Mi8n1SZdC96k1lypmlVzOZc3NG+7J0OPYK15U7fdP9XBCwWoBDcVLzd6/tZV37Re3ynwsqiyutReTnVFqLoCH4XC8SpMm/jv5ldV1bLR8IqgsbAXXvmBjrcNvebTxmteXfhOViblX/ArzG1eVZ6AN/iuv6MYUtQpW6uUMSThHosfQKsABiEfHWEEqxjZdGdNrzIccENp7DlOgVufFNuat9FUkrxgj7s07/eOngyQglew0uyfQluR+2Z9f2BNgazvrl5foRqWCEbfEzF5yL5oNpn5g+a6FXtJ1NRDw+Gt2XVd8HYuM8LapyfDK7tBtCd8Ye/5n1K31oGow9BUWtRUgFFdZyrFK2dW9pjgkx8wg//M9Yj4TPgoXeyEz73cSqC2B68rUxo1z2EPvM3eyT24USRtTvGdUnl+1P3RomudOKy+jk9/nKZxvb5Pi52kOAh2gnZXiDfBuZgl8rKLgTitoT4aXjwGXrXIkBcNzIOXKUSKj5qYArepVZvwnuQq3HDIFPtQ2lqHlq0q197gx2CvRxXr8UhVodOwHeseh5b/oUDnBqrX4eXdI3Tf020frr9rjFwmP9vwooIPqzTl3ZB1fNU7e6KCUL9DR30XgDcTXcGVj/RuClp96N3uJZz+/qOoWzje5p2geYvmUJsFL9iI9YH3iMQ6S9V1kOZlThqhRQtjCber78IXiXg7T5bWpzfSHFr+cOGKN3zGjZLVouoWvDjz5Ai4GRCAPV7VZnN1aF7tHwwfM2J4UpNGfVP+xUZ9+erqbolNLOFsyWvXtorhCr4FQkR/hpdOX3+GE26Js2X1yvDK7tNDbRa8R6Ua5ET5TW6LaDyGwFv3l2VddhYp+MBLdw9y2zYjDHnz/cQsR1X2vqWYZXW1W2OA5i3Ed5ybzYuxt2ss1fvgrduWxkRj1DeTS38PC1dHViWyP6plzIYnWTfD0PEMZdsyZ1pmR70vV4VXDbUHhBaAV2oM42X4CkB/ZSC80GSqmX7F0qPmkUNLJdSILhowau5jOf+5IcFNjhzZmAPg3TeH4zUJ3XZPd8Jr1nevnCI+we36GqaTcDXyAu4WOCUWu62egJEUqK0ArMyZvmnnSTpwsvXNBq851ObZvGz1JzRB3VMqbeqB8GIUf+faZ+dlXXtl+kmmfabcB8cGa/SdnNZ8r18Gj4DXufURvacWdCjpTnhVfeFFcXOFXy/Y6anv3QLXrAVuE81Ce5jd8L7t9r0eZbkmvPv2UJsDr8BQud3EV1KzhGHw0g7We3FygVuPqWirefW+unEgNEsaDqJZa4pLKLPwGY0wG8RHLgvCW69vIep7Xwtju1Xfu/ns+rumTUBrm0r/shv5ad2P+5Lwdgy1efAKFkqj/7zaPDIMXhF1IPxscafiFTNU7WV04xTtfa+wwzhpD60WvLjIslpsEf8IoLUcvLinvvUOFLsDua6AbswlzAb5YobuwURsQsrdUxlecnhxeLuG2iLwoha87hh4lXILjSZT+xPqa3lTzbfNgJqnssO3rht3P1TzrgBvT33rE03Vntbq9Z0LL2l5hjRLseDipuLdDt6OoTYL3mwheImwxP17MxagscDVhZ2uw4sKT0VQgG8dlx12pGzNFrw0AsiP/+LrCq8Abynr66W6wrBRWHRrBrIOvMqG1HpVrxFPvtobb5pvLwOvAsts3FcAryQIYut0mFZrgaujF7Mb8GYisq/D9MgasLbhBd+w69YXhUvDKwuNrta3UPXF68BborDZoGpNTHId89Uy38bDqxtkMrwqCM00YTrhFWVvBK/yZ1YXHanWWuDqUby/Aa9yGremYvl6yj/ShFc6jwxDeXl4ZX19/Kij/sbX927u7pqftpdrco0IXvJAtuHjAU2E9zgIXpD/exNePdTwDbPhvC68OY+SUlVgO2FuiGkgZNgMVGr6Ww23WB+84FwPe3zrRLSBeL02vEHD97eKzRuKPXWjvsHo+t4ttFy7VA1HNetvXOYqVGM/Hd6o4fhuwgtb3v8ZRdF/xqi88bZ+R+BI7WlF3TszAV50G14aYcLEq6/EaI/oEFkvw83ODJpu3l54xbY1/fAvfUjsO80GLHtvvQWbcjDC5836ZlffdHmzwdu1fRzPfF7Kr4eTDYZX7r6IwzCk6ewZM0+IoYZbe0L6aVwnXGr2O63McHjz2/C2fBbaIWvEWzWa7K/8VWvTax+88hdpmjd1srIkiw54RWSiu7usAG+g4PV1EM6+Hsfb6RjJ1oDXsCG/dBhVHfFlE+AVc2ogzFS1g2Wee8NFsS8KfMto6BpqNXhL/ipqrAmzCJxWvWbTNHiLPZW68SUmThFvZUaMC3lsTzm98BoBSEW3d6/z7Tp8f/PhxSqc5tQYrNg8VtHaxDrcqO88eMm+tVyTO0xy4hH76x1dMRBeHTArovqIUBWPM4Ya7oF3r5YromuJ4za9NUuYDZ2OVNGMOt7qKSNXllo34FUu7ZZG88waH+sPWANeGbuibJGMB8GKMsFoSoWbN6u3kLA5vVXgLbqC5QwzsbakC4/FNHgLthoLvhyaYSKHse97bA+1Brx0+eC6eq2k/Ri/Dof3fh68ZkjZvktlPiI0AF7pcUibaqPevDoW+rgWvPqgoXiTOrw36+uhNTYpfsrpwNyRbsBrHoLdTzIbYHETBP+Q6kYNBmfYsYkbQ60OL7TXf0FhciEFJfjXjZ41NK9amTWK1R5aPAhetcDjEcKtKE7eH6Tu+V4B3kwdQpX1acDbY1sqk82YaJaDt3tiasKru2JiYE6DQHHiYPx6TWrRMOsI4ut83B6pc4KouordsvASrM8nllf3KK7CC2eCUrdfo7GvHBvnSpaHF4J14WeBqb+a8OqzCx7qqi9eAV51rLzWtS14S6zPY5bj4L3jrsh9kfEcSviIngJ3Nzi4tGeo7TvgTRD35tPCMrEIlNZhv6/ksYudfC68ZpaLPboWg3MVXmXB12IiM0JUGGf5TR2WR/9GS8ObQbftxbmoeFe3ExrwSsfeuPreLRCFXu/aFrzapgn6ZvpueJ0LW5ZnkL+OVJg1BJxtFeEStajl6UNNwRsTRm6tsFiw2721Xe1p3ExHEzzNhtf0H+2vuT2vw6sNB08YdszB8ZTx4uL9oxqecpZbXvOeoQTw1pje4xa8N+p7XB5eOa4b23pteNtHRQfBC+mAIr+ezgqOp6rDzz8n5Jvo1KLCDAk/Jd/qhQU8YO9qIHLQUTFvPrxwtqCV/Kbo2KMAD6Vz9ZSDF6a60jTnQJTQvwXc+cjI4q7AEi0NL/bjOI5CGrUL72zu/bThlcNsXH3v5kehh/U8mB3wwim1sOs44Q14YQs1hUxZMWShy3Pfh4bYuUMiJcYMNQ0vTREAqdwgA1zuscIkut2FYdjVC2QigbrzTYySWfAe1CHAB51Txtij0PkVzEO3HVkq1A6n2P+gtYwT7ozjZNUcEovBe6SLE5FehQ4T8wxIB7ylsl+M/GXGCafO+t7NYDfptCG74DXOYxbD4FWZWnSCGyM3zXh2+4Yaa6KrhaWtDVZ9EkCmcKlr8yXgbee+qIeRU6vYyFMjOOjID5TKwEhqLDEdYlaynt9ncXhVtp1ChZH1wNtV3//Qab3oe7Xrezc3rKG1c9oFr3k0thiQbN1zQp1piKkGI+rTDSckZc/6lmvUFgldt7ssKOwffvdAKXQ4lDYpF4S3nftCn1onrfyMBrw9eeSg3kZmsdp3TbfOCvBSR20hdi7DHpu3o76Vrm/VyqE2E155VKuFYye8Pa7L/psCLn/5x85tZ1oTGQuL6UOtK8ImPwfdhaW0sAxdhdelnUPqG0NLwFtKf1nqmWk5RNjFFHjhmOPfdzWlwHPomcNzUXhTlnQwovGnJx2t1QMvadS3vkexLLxSl4K59HMAvFi8GqzcCbkJL8t/fX8GI1dMguIPaq9laMLVm71Djb7anmVniVQiWF1YQpMX9o8G/innufFCebgEvEYuAw/XImjwRHjZNOMEu0aC39rwXBJeNlDo8w/6SDNrlE54Df9gjs2TQiwgYll4ob8/+76fdGT33ycJ/cWh4/OJ/9nrMkjhF/DLmqHBE3n7kF6NWunw/wAWGh5CE29GgRUfSGfpNBaGecpjozDnnOwR6rdP4LQMZCiH1WTHYGrWhrVUT9Hi7ZLOT/Am8y9dj/ESX4v+6We/U/gHCG8Jmmg85C2aU5VXL9NvdoV4vcQnQ6n4zPLPxHStrVon178AxZQY/2jV1+v4Bnqo1Tff9tb30ZcVELW4wzoDfLHSFUSVSrCa5Sqnf4GHzUFryQqXO+M9rj8cr3ypBc7Wq+8MeEnvFTzdv+j/fO/tMPQmGNnaGO/3c3rzSum6MImr8dcrt33ALTXFoPrjKzcKdd7IU79qp/sxnbf2ENwjNYBhL4bQz3a+Pu67MGhQ6xs3NdE2JD23LHW3yPD6Vttq3m3V9pspzAra8h42K1YsvFasWHitWHitWLHwWrFi4bVixcJr5T3K/wclBhxRU8s5twAAAABJRU5ErkJggg==";

function nav(session, opts) {
  opts = opts || {};
  const NFN = mode.isNetfree();
  const d = db.load();
  const settings = d.settings;
  // החשבון מחולק לשניים: rightFirst (אזור אישי / שם הלקוחה) יושב בראש עמודת החשבון בצד שמאל של הסרגל, ו-right
  // (עדיין לא נרשמתי / יציאה) יושב מתחתיו - לפי בקשה מפורשת.
  // update168: כפתור אחד בלבד - "התחברות / הרשמה" למי שלא מחוברת, ו"אזור אישי" (+ התנתקות) למחוברת.
  let rightFirst = "";
  let right = `<a class="nav-btn sc-login-btn" href="/login">התחברות / הרשמה</a>`;
  if (session && session.role === "customer") {
    const customer = d.customers.find((c) => c.id === session.id);
    const label = customer ? esc(customer.name) : "האזור שלי";
    const freelancerUnread = linkedFreelancerUnreadCount(session);
    // "מעבר למצב עצמאית" מוצג בתפריט רק כשיש הודעות ממתינות כעצמאית (2026-09-02, לפי בקשה
    // מפורשת) - כפתור עם badge, לא קישור רגיל, כי המעבר הוא POST (יוצר session חדש). הכפתור
    // "מעבר למצב לקוחה" בעל המשמעות ההפוכה כבר קיים כל הזמן בפאנל /freelancer-dashboard עצמו.
    const switchToFreelancerBtn = freelancerUnread > 0 ? `
      <form method="post" action="/account/switch-to-freelancer" style="display:inline;">
        <button type="submit" class="nav-link" style="background:none;border:1px solid transparent;cursor:pointer;font:inherit;" title="יש לך הודעות ממתינות כעצמאית">🧵 הודעות כעצמאית${badge(freelancerUnread)}</button>
      </form>` : "";
    rightFirst = `<a class="nav-link" href="/account" title="${label}">אזור אישי${badge(unreadChatCount(session))}</a>`;
    right = `${switchToFreelancerBtn}<a class="nav-link" href="/logout">🚪 התנתקות</a>`;
  } else if (session && session.role === "freelancer") {
    rightFirst = `<a class="nav-link" href="/freelancer-dashboard" title="אזור אישי">אזור אישי${badge(unreadChatCount(session))}</a>`;
    right = `<a class="nav-link" href="/logout">🚪 התנתקות</a>`;
  } else if (session && session.role === "influencer") {
    rightFirst = `<a class="nav-link" href="/freelancer-dashboard" title="אזור אישי">אזור אישי</a>`;
    right = `<a class="nav-link" href="/logout">🚪 התנתקות</a>`;
  } else if (session && session.role === "admin") {
    rightFirst = `<a class="nav-link" href="/admin" title="ניהול">ניהול${pendingBadge(pendingAdminCount())}</a>`;
    right = `<a class="nav-link" href="/logout">🚪 התנתקות</a>`;
  }
  // גרסת נטפרי (2026-11): אותו סרגל בדיוק כמו באתר הרגיל, רק עם הקישורים שקיימים בנטפרי.
  const nfAccountsOn = NFN && mode.accountsEnabled();
  if (NFN) {
    if (session && session.role === "customer") {
      const c = d.customers.find((x) => x.id === session.id);
      rightFirst = `<a class="nav-link" href="/account" title="${c ? esc(c.name) : "אזור אישי"}">אזור אישי</a>`;
      right = `<a class="nav-link" href="/logout">🚪 התנתקות</a>`;
    } else if (session && session.role === "freelancer") {
      rightFirst = `<a class="nav-link" href="/freelancer-dashboard" title="אזור אישי">אזור אישי</a>`;
      right = `<a class="nav-link" href="/logout">🚪 התנתקות</a>`;
    } else if (session) {
      rightFirst = "";
      right = `<a class="nav-link" href="/logout">🚪 התנתקות</a>`;
    }
  }
  // לוגו קטן בסרגל + "בס"ד" קטן לידו (במקום פס נפרד); אם אין לוגו מועלה - רק "בס"ד".
  const nfBrand = NFN ? mode.brandName() : "";
  const brandInner = NFN
    ? (settings.netfreeLogoDataUri
        ? `<img src="${esc(settings.netfreeLogoDataUri)}" alt="${esc(nfBrand)}" class="brand-logo" />`
        : `<span style="font-weight:800;font-size:20px;color:var(--dark);">${esc(nfBrand)}</span>`)
    : (settings.siteLogoDataUri
      ? `<img src="${settings.siteLogoDataUri}" alt="SheCan" class="brand-logo" />`
      : ``);
  const isHome = !!opts.home;
  const pluralName = esc((settings.influencersPageName || "").trim() || "SheCan Muses");
  const communityBadge = NFN ? "" : badge(communityUnseenCount(session));
  const arenaBadge = NFN ? "" : badge(arenaUnseenPollCount(session));
  // אזור אישי בתפריט התחתון/נייד: לפי סוג המשתמשת
  let myHref = "/login", myLabel = "התחברות / הרשמה";
  if (session && session.role === "customer") { myHref = "/account"; myLabel = "אזור אישי"; }
  else if (session && (session.role === "freelancer" || session.role === "influencer")) { myHref = "/freelancer-dashboard"; myLabel = "אזור אישי"; }
  else if (session && session.role === "admin") { myHref = "/admin"; myLabel = "ניהול"; }
  const favCustomerRec = (!NFN && session && session.role === "customer") ? d.customers.find((c) => c.id === session.id) : null;
  const favHref = favCustomerRec ? "/account#favorites" : "/login";
  const favCount = favCustomerRec ? (favCustomerRec.favorites || []).length : 0;
  const mobileMenuHtml = `<div class="sc-mobile-menu" id="scMobileMenu" hidden>
        <a href="/">🏠 דף הבית</a>
        <a href="/search">🔍 חיפוש</a>
        <a href="/deals">🎁 ${NFN ? "הטבות" : "הטבות SheCan"}</a>
        ${NFN ? `${mode.extraPagesEnabled() ? `<a href="/jobs">💼 דרושות</a><a href="/stories">סיפורי השראה</a>` : ""}<a href="/about">אודות</a>` : `<a href="/jobs">💼 דרושות</a>
        <a href="/stories">📖 סיפורי השראה</a>
        <div class="sc-mm-label">קהילה</div>
        <a href="/community">👥 קהילת SheCan${communityBadge}</a>
        <a href="/arena">🥊 הזירה${arenaBadge}</a>
        <a href="/riddle">❓ החידה השבועית</a>
        <div class="sc-mm-label">עוד</div>
        <a href="/influencers">${pluralName}</a>
        <a href="/about">מי אנחנו</a>`}
        ${NFN ? "" : `<a href="${favHref}">❤️ המועדפות שלי</a>`}
        ${(NFN && !nfAccountsOn) ? "" : `<a href="/join">📣 פרסמי את העסק שלך</a>
        <div class="sc-mobile-menu-account">${rightFirst}${right}</div>`}
        ${NFN ? "" : `<a href="/support" class="sc-mobile-menu-support">🎧 תמיכה</a>`}
        <button type="button" class="sc-mobile-menu-a11y" onclick="scToggleMobileMenu(false);scA11yTogglePanel();">${NFN ? "♿ נגישות" : "♿ עזרה ונגישות"}</button>
      </div>`;
  return `
  <div class="site-header-sticky sc-h3-wrap" id="scStickyHeader">
    ${`<header class="site-header sc-h4" role="banner" id="scSiteHeader">
      <div class="sc-h4-inner">
        <a href="/" class="sc-h4-brand" aria-label="${NFN ? esc(nfBrand) : "SheCan"} - דף הבית"><span class="sc-bsd">בס"ד</span>${NFN
          ? (settings.netfreeLogoDataUri ? `<img src="${esc(imgSrc(settings.netfreeLogoDataUri))}" alt="${esc(nfBrand)}" class="sc-h4-logo" />` : `<picture><source media="(max-width:720px)" srcset="${DEFAULT_SITE_LOGO_M}" /><img src="${esc(imgSrc(DEFAULT_SITE_LOGO))}" alt="${esc(nfBrand)}" class="sc-h4-logo sc-h4-logo-def" /></picture>`)
          : `${settings.siteLogoDataUri ? "" : `<picture><source media="(max-width:720px)" srcset="${DEFAULT_SITE_LOGO_M}" />`}<img src="${esc(settings.siteLogoDataUri ? imgSrc(settings.siteLogoDataUri) : imgSrc(DEFAULT_SITE_LOGO))}" alt="SheCan (שִׁיקֵן) - עצמאית נמצאת. לקוחה מוצאת." class="sc-h4-logo${settings.siteLogoDataUri ? "" : " sc-h4-logo-def"}" />${settings.siteLogoDataUri ? "" : "</picture>"}`}</a>
        <nav class="sc-h4-nav" aria-label="ניווט ראשי">${NFN
          ? `<a href="/search">חיפוש</a><a href="/deals">הטבות</a>${mode.extraPagesEnabled() ? `<a href="/jobs">דרושות</a><a href="/stories">סיפורי השראה</a>` : ""}<a href="/about">אודות</a>`
          : `<a href="/search">חיפוש</a><a href="/deals">הטבות</a><a href="/jobs">דרושות</a><a href="/stories">סיפורי השראה</a><a href="/arena" class="sc-h4-arena"><span aria-hidden="true">🥊</span> הזירה</a>`}</nav>
        <div class="sc-h4-actions">
          ${NFN ? "" : `<a class="sc-h4-fav" href="${favHref}" aria-label="המועדפות שלי" title="המועדפות שלי">${railIcon("heart", 22)}${favCount ? `<span class="sc-h4-favn">${favCount}</span>` : ""}</a>`}
          ${(NFN && !nfAccountsOn) ? "" : `<a class="sc-h4-my" href="${myHref}" title="${myLabel}">${railIcon("user", 22)}<span class="sc-h4-mylabel">${myLabel}</span></a>
          <a class="sc-h4-pub" href="/join"><span aria-hidden="true">📣</span> פרסום עסק</a>`}
          <button type="button" class="sc-h3-menu${opts.noRail ? " sc-h3-menu-always" : ""}" id="scBurger" aria-label="תפריט" aria-expanded="false" aria-controls="scMobileMenu" onclick="scToggleMobileMenu()"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg></button>
        </div>
        ${mobileMenuHtml}
      </div>
    </header>`}
    ${dealsTickerHtml()}
  </div>
  <nav class="sc-bottom-nav${(isHome && !NFN) ? " sc-bn-home" : ""}" id="scBottomNav" aria-label="ניווט תחתון">
    <a href="/search" data-bn="/search"><span aria-hidden="true">🔍</span>חיפוש</a>
    <a href="/deals" data-bn="/deals"><span aria-hidden="true">🎁</span>הטבות</a>
    ${NFN ? `<a href="/about" data-bn="/about"><span aria-hidden="true">ℹ️</span>אודות</a>` : `<a href="/community" data-bn="/community"><span aria-hidden="true">👥</span>קהילה</a>`}
    ${(NFN && !nfAccountsOn) ? "" : `<a href="${myHref}" data-bn="${myHref}"><span aria-hidden="true">👤</span>${myLabel}</a>`}
  </nav>`;
}

function footer() {
  if (mode.isNetfree()) return netfreeFooter();
  return `
  <footer class="site-footer" role="contentinfo">
    <div class="container footer-inner">
      <div>SheCan <span aria-hidden="true" style="color:var(--danger);">♥</span> עצמאית נמצאת. לקוחה מוצאת.</div>
      <nav class="footer-links" aria-label="קישורי תחתית"><a href="/about">מי אנחנו</a> · <a href="/how-it-works">איך זה עובד</a> · <a href="/tools/pricing">מחשבון תמחור לעצמאיות</a> · <a href="/faq">שאלות נפוצות</a> · <a href="/reviews">מה אומרות עלינו</a> · <a href="/contact">דברו איתנו</a> · <a href="/coming-soon">COMING SOON</a> · <a href="/terms">תקנון</a> · <a href="/privacy">מדיניות פרטיות</a> · <a href="/accessibility">הצהרת נגישות</a></nav>
    </div>
  </footer>`;
}

const CSS = `
:root{
  color-scheme: light;
  --cream:#F3EDE8; --rose:#c1b2a1; --rose-dark:#9a8e81; --accent:#8a6d5a;
  --dark:#5D5E56; --gray:#5D5E56; --white:#FBF8F4; --danger:#B5453B; --ok:#5C7A5A;
  --brand-font:"Heebo","Egul","Rubik","Assistant","Futura","Century Gothic","Poppins",sans-serif;
  /* "הזירה" - עמוד קהילתי מודגש בכוונה, בצבע שונה ובולט מהפלטה הרכה של שאר האתר. */
  --arena:#A6265B; --arena-dark:#7C1743; --arena-light:#F7E3EB;
}
*{box-sizing:border-box;}
html{font-family:"Heebo","Assistant","Rubik","Segoe UI","Arial",sans-serif;font-size:19px;}
body{
  margin:0; color:var(--dark); font-weight:400;
  font-family:"Heebo","Assistant","Rubik","Segoe UI","Arial",sans-serif; line-height:1.75;
  letter-spacing:-0.1px;
  background-color:var(--cream);
}
.container{max-width:1080px;margin:0 auto;padding:0 24px;}
a{color:inherit;text-decoration:none;}
.site-header-sticky{position:sticky;top:0;z-index:10;}
/* הסתרת הסרגל העליון (כולל הלוגו) בגלילה למטה במובייל בלבד - לפי בקשה מפורשת 2026-09-14, כדי
   לפנות עוד מקום למסך. הגלילה למעלה מחזירה אותו "לאט לאט" (טרנזישן 0.5s). ר' scSetupHeaderHide
   בסקריפט הגלובלי למטה - הוא זה שמוסיף/מוריד את sc-header-hidden בהתאם לכיוון הגלילה. בדסקטופ
   (מעל 720px) הכותרת נשארת sticky כרגיל בלי שום הסתרה, בדיוק כמו היום. */
/* הסרגל מתקפל בגלילה למטה (בכל הגדלים); הבאנר הרץ של ההטבות נשאר תמיד על המסך. --sc-hdr-h נקבע ב-JS. */
.site-header-sticky{transition:transform .4s ease;}
.site-header-sticky.sc-header-hidden{transform:translateY(calc(-1 * var(--sc-hdr-h, 0px)));}
/* Persistent "בס"ד" strip: always shown at the very top of the page, above the (sticky) header
   row, in its own thin bar rather than merged into the nav row. */
.bsd-strip{text-align:right;font-size:13px;font-weight:700;color:var(--gray);background:var(--cream);padding:4px 24px;border-bottom:1px solid #e5ddd0;}
.site-header{background:rgba(251,248,244,.88);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);border-bottom:1px solid #e5ddd0;}
.header-inner{display:flex;align-items:center;justify-content:space-between;padding:10px 20px;flex-wrap:wrap;gap:8px 10px;}
/* The header's own inner row is allowed a bit wider than the site's normal 1080px content
   column, so the nav buttons sit a little further toward the right edge on wide screens
   instead of lining up with the (narrower) main-content column below it, per explicit request. */
.site-header .header-inner{max-width:1200px;}
.brand{font-family:var(--brand-font);font-size:28px;font-weight:800;letter-spacing:1px;color:var(--dark);}
.brand .heart{color:var(--dark);font-size:20px;vertical-align:middle;}
.brand-logo{height:34px;display:block;}
.top-banner-wrap{position:relative;overflow:hidden;}
.top-banner{width:100%;display:block;max-height:120px;object-fit:cover;cursor:pointer;}
.unread-badge{display:inline-block;background:var(--danger);color:var(--white);border-radius:10px;font-size:11px;font-weight:800;padding:1px 6px;margin-inline-start:4px;vertical-align:middle;}
.pending-badge{display:inline-block;background:var(--ok);color:var(--white);border-radius:10px;font-size:11px;font-weight:800;padding:1px 6px;margin-inline-start:4px;vertical-align:middle;}
.whatsapp-link{display:inline-flex;align-items:center;gap:4px;color:#25D366;font-weight:700;text-decoration:none;font-size:14px;}
.chat-thread{max-height:320px;overflow-y:auto;margin-bottom:14px;}
.chat-msg{padding:10px 14px;border-radius:12px;margin-bottom:8px;max-width:80%;}
.chat-msg.from-customer{background:var(--cream);margin-inline-end:auto;}
.chat-msg.from-freelancer{background:var(--rose);color:var(--white);margin-inline-start:auto;}
.chat-msg.from-admin{background:var(--rose-dark);color:var(--white);margin-inline-start:auto;}
.chat-msg.from-asker{background:var(--cream);margin-inline-end:auto;}
.chat-msg .chat-meta{display:block;font-size:11px;opacity:.75;margin-top:4px;}
.chat-target-label{display:block;font-size:11px;font-weight:700;opacity:.85;margin-bottom:4px;}
.badge-available{background:#5C7A5A;}
.badge-verified{background:#3B6E91;cursor:help;}
.deals-ticker-wrap{background:var(--cream);border-bottom:1px solid rgba(0,0,0,.06);display:flex;align-items:stretch;}
.deals-ticker-label{flex:0 0 auto;display:flex;align-items:center;justify-content:center;text-align:center;background:var(--rose-dark);color:var(--white);font-weight:800;font-size:11px;line-height:1.3;padding:4px 9px;}
.deals-ticker-scroll{flex:1 1 auto;min-width:0;overflow:hidden;white-space:nowrap;padding:9px 0;}
.deals-ticker-track{display:flex;width:max-content;animation:sc-deals-ticker-scroll 45s linear infinite;}
.deals-ticker-content{display:flex;align-items:center;}
.deals-ticker-item{display:inline-flex;align-items:center;gap:4px;font-size:13.5px;white-space:nowrap;padding:0 4px;}
.deals-ticker-item a{color:var(--rose-dark);font-weight:800;text-decoration:none;}
.deals-ticker-item a:hover{text-decoration:underline;}
.deals-ticker-subcat{font-size:11px;opacity:.65;font-weight:600;}
.deals-ticker-sep{margin:0 16px;opacity:.4;}
.deals-ticker-sep-logo{opacity:.7;display:inline-flex;align-items:center;}
.deals-ticker-sep-logo img{height:13px;width:auto;display:block;}
@media (max-width:720px){.deals-ticker-label{font-size:9.5px;padding:4px 7px;} .deals-ticker-item{font-size:12.5px;}}
/* translateX חיובי (לא שלילי!) בכוונה - זה אתר RTL, אז הבלוק של הסרט "צמוד" מטבעו לקצה
   הימני של המכולה ומתפשט שמאלה (הפוך מ-LTR, ששם הבלוק צמוד לקצה השמאלי ומתפשט ימינה). כדי
   שהטריק של "שני עותקים זהים + הזזה בדיוק ברוחב עותק אחד = לופ חלק בלי קפיצה" יישאר גם ללא
   רווח ריק באמצע האנימציה, ההזזה צריכה ללכת לכיוון ההפוך מ-LTR - ימינה (חיובי), לא שמאלה
   (שלילי). עם translateX שלילי (כמו שהיה) הסרט "נגמר" בהדרגה מהצד הימני (ליד התווית) ונחשף שם
   רקע ריק - בדיוק התקלה שדווחה. אומת בפועל עם מדידת רוחב אמיתי בדפדפן בכמה נקודות זמן
   באנימציה (0%, 25%, 50%) - עם translateX(50%) המכולה מכוסה לגמרי בכל נקודת זמן. */
@keyframes sc-deals-ticker-scroll{from{transform:translateX(0);}to{transform:translateX(50%);}}
@media (prefers-reduced-motion: reduce){.deals-ticker-track{animation:none;overflow-x:auto;}}
.review-response{background:var(--cream);border-radius:8px;padding:10px 14px;margin-top:10px;font-size:14px;}
.sc-zoomable{cursor:zoom-in;}
.gallery-thumb{width:150px;height:150px;border-radius:10px;flex-shrink:0;background-color:var(--cream);background-repeat:no-repeat;}
/* Was a dark/near-black overlay - per explicit request, switched to the site's own cream tone
   so a photo that doesn't exactly fill the frame (different aspect ratio than the screen)
   shows warm cream letterboxing around it instead of stark black bars. */
.sc-lightbox-overlay{position:fixed;inset:0;background:rgba(243,237,232,.97);display:none;align-items:center;justify-content:center;z-index:200;padding:24px;cursor:zoom-out;}
.sc-lightbox-overlay img{max-width:92vw;max-height:92vh;border-radius:10px;box-shadow:0 10px 40px rgba(0,0,0,.4);}
.profile-detail{text-align:right;max-width:520px;margin:0 auto;}
.profile-detail p, .profile-detail .muted{text-align:right;}
.narrow-panels .panel{max-width:640px;margin-left:auto;margin-right:auto;}
.gallery-scroll{display:flex;gap:12px;overflow-x:auto;padding-bottom:6px;scroll-behavior:smooth;}
.gallery-scroll .gallery-thumb{flex-shrink:0;}
.sc-lightbox-nav{position:absolute;top:50%;transform:translateY(-50%);background:rgba(255,255,255,.85);border:none;border-radius:50%;width:44px;height:44px;font-size:22px;cursor:pointer;color:var(--dark);z-index:201;}
.sc-lightbox-nav.sc-lightbox-prev{right:24px;}
.sc-lightbox-nav.sc-lightbox-next{left:24px;}

/* ---- סטטוסים 24 שעות (2026-09-02) - פס עיגולים קבוע (bottom/side, ר' statusRailHtml) +
   מציג/viewer מסך מלא, בדיוק כמו lightbox אבל עם תמונה/וידאו + לב + שיתוף + קישור לפרופיל. ---- */
/* רקע הפס שקוף בהרבה (2026-09-03, לפי בקשה מפורשת - "כמו בווצאפ") - היה כמעט אטום (.94),
   עכשיו רק "רמז" עדין של רקע לבן מאחורי העיגולים עם טשטוש קל, כדי שהעיגולים עצמם עדיין
   קריאים על רקע כהה/עמוס בלי להסתיר את מה שמאחורי הפס. */
.sc-status-rail{position:fixed;z-index:150;display:flex;gap:10px;background:rgba(255,255,255,.16);backdrop-filter:blur(4px);}
/* padding-right (פיזי, לא inline-end, בכוונה - בלי קשר לכיווניות RTL) שומר מקום פנוי בקצה
   הימני של הפס לפני העיגול הראשון, כדי שהוא לא ייכנס לשטח הקבוע של כפתור "לתמיכה לחצי"
   (position:fixed;bottom:20px;right:20px;z-index:500 - גבוה מה-z-index של הפס עצמו, ולכן
   הכפתור תמיד "מנצח" ומכסה כל מה שמצטלב איתו) - נוסף 2026-09-02 לפי דיווח מפורש שהכפתור מסתיר
   סטטוסים. */
.sc-status-rail.sc-status-bottom{left:0;right:0;bottom:0;overflow-x:auto;align-items:center;padding:10px 14px;padding-right:190px;padding-left:80px;box-shadow:0 -2px 14px rgba(0,0,0,.08);}
/* bottom:100px (במקום max-height:70vh בלבד) - עוגן קבוע גם למטה, לא רק למעלה, כדי שהפס לעולם
   לא יגיע לשטח הכפתור הקבוע בפינה הימנית-תחתונה (אותה הערה כמו למעלה). overflow-y:auto נשאר
   כדי שרשימה ארוכה של סטטוסים תגלול בתוך הפס במקום לדחוף אותו מעבר לעוגן התחתון. */
.sc-status-rail.sc-status-side{top:110px;right:0;bottom:100px;flex-direction:column;overflow-y:auto;padding:14px 10px;border-radius:12px 0 0 12px;box-shadow:-2px 2px 14px rgba(0,0,0,.08);}
/* צבע הטבעת נקבע דינמית ב-JS (ר' scRefreshStatusRings) לפי מה שכבר נצפה בדפדפן הזה - בדיוק
   כמו בווצאפ: ירוק = יש עוד סטטוס שלא נצפה, אפור-בהיר = הכל כבר נצפה, ואם יש כמה קבצים -
   טבעת מחולקת לפי מספר הקבצים עם פס לכל אחד בנפרד (2026-09-03, לפי בקשה מפורשת). הצבע כאן
   הוא רק ברירת מחדל למקרה שה-JS עוד לא רץ (למשל תצוגה ראשונית לרגע לפני שהסקריפט מתחיל).*/
.sc-status-circle{flex-shrink:0;width:56px;height:56px;border-radius:50%;padding:2px;background:#25D366;cursor:pointer;}
.sc-status-circle img{width:100%;height:100%;border-radius:50%;object-fit:cover;border:2px solid #fff;display:block;}
.sc-status-circle-fallback{width:100%;height:100%;border-radius:50%;border:2px solid #fff;background:var(--rose-dark);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:20px;}
.sc-status-viewer-overlay{position:fixed;inset:0;background:rgba(20,16,14,.95);display:none;align-items:center;justify-content:center;z-index:300;flex-direction:column;padding:20px;}
.sc-status-viewer-media{max-width:92vw;max-height:70vh;border-radius:10px;}
.sc-status-viewer-actions{display:flex;gap:10px;margin-top:16px;flex-wrap:wrap;justify-content:center;align-items:center;}
.sc-status-viewer-name{color:#fff;font-weight:800;}
.sc-status-viewer-close{position:absolute;top:16px;left:16px;background:rgba(255,255,255,.15);color:#fff;border:none;border-radius:50%;width:40px;height:40px;font-size:20px;cursor:pointer;}
.sc-status-viewer-nav{position:absolute;top:50%;transform:translateY(-50%);background:rgba(255,255,255,.15);color:#fff;border:none;border-radius:50%;width:44px;height:44px;font-size:22px;cursor:pointer;z-index:301;}
.sc-status-viewer-nav.sc-status-viewer-prev{right:16px;}
.sc-status-viewer-nav.sc-status-viewer-next{left:16px;}
.card, .panel, .price-card, .search-box, .weekly-tip, .review, .table-simple, .site-footer{background:var(--white);}
/* Nav links pulled close together (not spread across the full header width) - only the
   account-area links (nav-side, below) stay pinned to the far left, per explicit request. */
.main-nav{display:flex;align-items:center;gap:10px;flex-wrap:wrap;flex:1 1 0;min-width:0;justify-content:flex-start;}
.nav-link{display:inline-flex;align-items:center;gap:4px;font-size:14px;color:var(--gray);padding:6px 8px;font-weight:600;border-radius:8px;border:1px solid transparent;transition:border-color .15s ease,background .15s ease;white-space:nowrap;}
.nav-link:hover, .nav-link.nav-active{background:var(--cream);border-color:var(--rose-dark);}
/* "עדיין לא נרשמתי" + "אזור אישי" pinned to the far (visual) left of the bar, per explicit request. */
.nav-side{display:flex;flex-direction:column;gap:6px;align-items:center;font-size:14px;margin-inline-start:auto;padding-inline-start:10px;flex-shrink:0;}
@media (max-width:720px){.main-nav{flex:1 1 100%;} .nav-side{flex-direction:row;flex-wrap:wrap;justify-content:center;width:100%;margin-inline-start:0;padding-inline-start:0;}}
/* מסך רחב: כל הסרגל (הניווט + אזור אישי/שם הלקוחה + עדיין לא נרשמתי/יציאה) בשורה אחת ומרווחת, בלי פסים מפרידים
   (הפסים הוסרו לגמרי לפי בקשה מפורשת). במסכים צרים יותר הסרגל נשבר לכמה שורות כמו קודם. */
@media (min-width:1240px){
  .header-inner{flex-wrap:nowrap;gap:0 8px;padding-inline:16px;}
  .site-header .header-inner{max-width:1360px;}
  .main-nav{flex:0 1 auto;flex-wrap:nowrap;gap:2px;}
  .nav-side{flex-direction:row;gap:2px;margin-inline-start:0;padding-inline-start:0;}
  .main-nav .nav-link,.nav-side .nav-link,.nav-side .nav-btn{font-size:13.5px;padding:7px 11px;position:relative;}
  .nav-side .nav-btn{margin-inline-start:6px;}
}
.nav-btn{display:inline-flex;align-items:center;gap:6px;background:var(--rose);color:var(--white);padding:6px 12px;border-radius:8px;font-size:14px;font-weight:700;border:1px solid var(--rose-dark);transition:background .15s ease;white-space:nowrap;}
.nav-btn:hover{background:var(--rose-dark);}
/* "יש לי עסק" - emphasized CTA within the regular nav flow. */
.nav-link-cta{background:#fff7f0;border:1.5px solid #cfa193;color:#8a5240;font-weight:800;}
.nav-link-cta:hover, .nav-link-cta.nav-active{background:#fbe9df;border-color:#b98576;}
/* "קהילת SheCan" (מאגרי קהילה) - צבע ייעודי לפי בקשה מפורשת (#5d5e56, אפור-חום מושחם), כדי
   שהכפתור יבלוט בנפרד מכל שאר קישורי הניווט - כיתוב בהיר על רקע כהה, בדיוק כמו "הזירה". */
.nav-link-community{background:#5d5e56;border:1.5px solid #5d5e56;color:var(--white);font-weight:800;}
.nav-link-community:hover, .nav-link-community.nav-active{background:#46473f;border-color:#46473f;color:var(--white);}
main{min-height:60vh;padding:18px 0 60px;}
/* Text halo: instead of one big translucent box wrapping the entire page content (which used
   to sit behind panels/cards too, even though those are already opaque), the halo now only
   hugs loose text that sits directly on the page background - headings and intro paragraphs
   that are NOT inside a .panel/.card/.arena-section etc. It's a soft text-shadow rather than a
   background box, so it follows the exact shape of the letters (no padding, no expanding
   rectangle) and stays legible over a busy custom background image without ever showing when
   there's no text there to protect. Selected via direct-child combinators so it only reaches
   loose headings/paragraphs, not text nested inside cards/panels (which already sit on solid
   white and need no help). */
main > .container > h1,
main > .container > h2,
main > .container > p,
main > .container > .hero,
main > .container > .hero *,
main .main-col > h1,
main .main-col > h2,
main .main-col > p,
main .main-col > .hero,
main .main-col > .hero *{
  text-shadow:0 0 6px rgba(251,248,244,.75),0 0 6px rgba(251,248,244,.75),0 0 12px rgba(251,248,244,.55);
}
/* Accessibility: labels now wrap their form controls (for screen-reader association).
   Force block layout + full width on every wrapped control so the visual result stays
   identical to before the wrap - this matters most for file inputs, which are inline by
   default and would otherwise sit on the same line as the label text. */
label > input:not([type=checkbox]):not([type=radio]),
label > select,
label > textarea{display:block;width:100%;margin-top:4px;}
/* Accessibility: skip-to-content link, visible only when focused (keyboard/screen-reader users
   can jump straight past the nav bar to the main content instead of tabbing through every link). */
.skip-link{position:absolute;top:-60px;right:10px;background:var(--rose-dark);color:var(--white);padding:10px 20px;border-radius:0 0 10px 10px;z-index:1000;font-weight:700;transition:top .15s ease;text-decoration:none;}
.skip-link:focus{top:0;}
main:focus{outline:none;}
/* Accessibility: a clear, consistent focus ring for keyboard navigation on every interactive
   element (links, buttons, form fields) - relies on :focus-visible so mouse clicks stay clean
   and only keyboard/assistive-tech focus shows the ring. */
a:focus-visible, button:focus-visible, input:focus-visible, select:focus-visible,
textarea:focus-visible, [tabindex]:focus-visible{outline:3px solid #1a56db;outline-offset:2px;border-radius:4px;}
/* Accessibility: user-facing toolbar (font size / high contrast / link underline / stop
   animations), preferences saved in localStorage and re-applied via JS on every page load. */
.sc-a11y-widget{position:fixed;bottom:20px;left:20px;z-index:500;}
.sc-a11y-toggle{width:52px;height:52px;border-radius:50%;background:var(--rose-dark);color:var(--white);border:none;font-size:24px;cursor:pointer;box-shadow:0 3px 12px rgba(0,0,0,.25);}
.sc-a11y-panel{position:absolute;bottom:62px;left:0;background:var(--white);border:1px solid #e5ddd0;border-radius:12px;padding:16px;width:220px;box-shadow:0 6px 24px rgba(0,0,0,.18);text-align:right;}
.sc-a11y-panel button{cursor:pointer;}
.sc-a11y-panel > div > button{background:var(--cream);border:1px solid #e5ddd0;border-radius:8px;padding:6px 12px;font-size:16px;flex:1;}
.sc-a11y-row-btn{width:100%;background:var(--cream);border:1px solid #e5ddd0;border-radius:8px;padding:8px 10px;font-size:14px;margin-bottom:8px;color:var(--dark);}
.sc-a11y-row-btn[aria-pressed="true"]{background:var(--rose);color:var(--white);border-color:var(--rose-dark);}
/* High contrast mode: near-black text on white/yellow, stronger borders. */
body.sc-a11y-contrast{background:#fff !important;color:#000 !important;}
body.sc-a11y-contrast, body.sc-a11y-contrast *{color:#000 !important;}
body.sc-a11y-contrast a{color:#00008B !important;}
body.sc-a11y-contrast .card, body.sc-a11y-contrast .panel, body.sc-a11y-contrast .price-card,
body.sc-a11y-contrast .search-box, body.sc-a11y-contrast .weekly-tip, body.sc-a11y-contrast .review,
body.sc-a11y-contrast .table-simple, body.sc-a11y-contrast .site-footer, body.sc-a11y-contrast .site-header,
body.sc-a11y-contrast main > .container{background:#fff !important;border:1px solid #000 !important;}
body.sc-a11y-contrast .nav-btn, body.sc-a11y-contrast .btn{background:#000 !important;color:#fff !important;}
body.sc-a11y-underline a{text-decoration:underline !important;}
body.sc-a11y-noanim, body.sc-a11y-noanim *{transition:none !important;animation:none !important;scroll-behavior:auto !important;}
/* כפתור צף "יש לך שאלה? 💬" - מופיע בכל עמוד, בצד הנגדי לווידג'ט הנגישות (ימין ולא שמאל)
   כדי שהם לעולם לא יתנגשו זה בזה. */
.sc-support-widget{position:fixed;bottom:20px;right:20px;z-index:500;}
/* חתימה עדינה מוצמדת בתחתית כל הדפים (2026-10-10) - קטנה, שקופה למחצה, ולא תופסת לחיצות. */
.sc-signature{position:fixed;bottom:76px;left:10px;width:66px;transform:rotate(-4deg);z-index:5;opacity:.55;pointer-events:none;user-select:none;}
.sc-signature img{display:block;width:100%;height:auto;}
@media(max-width:600px){.sc-signature{width:56px;bottom:72px;left:8px;}}
@media print{.sc-signature{display:none;}}
.sc-support-widget-btn{display:flex;align-items:center;gap:6px;background:var(--rose-dark);color:var(--white);border:none;border-radius:999px;padding:12px 18px;font-size:15px;font-weight:800;cursor:pointer;box-shadow:0 3px 12px rgba(0,0,0,.25);text-decoration:none;}
.sc-support-widget-btn:hover{background:var(--dark);}
/* כפתור התמיכה: מופיע מורחב ("לתמיכה לחצי כאן") בשניות הראשונות, ואז מצטמצם לעיגול עם סמל שירות
   לקוחות (🎧). ריחוף/מיקוד מרחיב אותו שוב. הצמצום מתבצע ב-scSupportCollapse בסקריפט למטה. */
.sc-support-widget-btn .sc-support-label{display:inline-block;white-space:nowrap;max-width:200px;overflow:hidden;transition:max-width .45s ease,opacity .35s ease;opacity:1;}
.sc-support-widget-btn .sc-support-icon{font-size:20px;line-height:1;}
.sc-support-widget-btn{transition:padding .45s ease,gap .45s ease,background .2s;}
.sc-support-widget.sc-support-collapsed .sc-support-widget-btn{padding:0;gap:0;width:52px;height:52px;justify-content:center;}
.sc-support-widget.sc-support-collapsed .sc-support-label{max-width:0;opacity:0;}
.sc-support-widget.sc-support-collapsed:hover .sc-support-widget-btn,.sc-support-widget.sc-support-collapsed:focus-within .sc-support-widget-btn{padding:12px 18px;gap:6px;width:auto;height:auto;}
.sc-support-widget.sc-support-collapsed:hover .sc-support-label,.sc-support-widget.sc-support-collapsed:focus-within .sc-support-label{max-width:200px;opacity:1;}
/* "Add to home screen" install banner - fixed bar at the bottom of the screen, above the
   accessibility widget so the two never overlap. Made large/bold on purpose (thick rose top
   border, big emoji, bold text, roomy padding) so it's impossible to miss - per explicit
   request, it only ever shows once per browser (see scShowInstallBannerOnce in the script
   below), so being this prominent doesn't turn into a recurring annoyance. */
#scInstallBanner{position:fixed;bottom:0;left:0;right:0;background:var(--white);border-top:5px solid var(--rose-dark);box-shadow:0 -6px 22px rgba(0,0,0,.18);padding:18px 22px;display:flex;align-items:center;justify-content:center;gap:16px;flex-wrap:wrap;z-index:600;font-size:17px;font-weight:700;text-align:center;line-height:1.5;animation:scInstallBannerIn .35s ease-out;}
#scInstallBanner .sc-install-emoji{font-size:26px;line-height:1;}
#scInstallBanner button[data-sc-install]{font-size:16px;padding:10px 24px;}
#scInstallBanner button[data-sc-dismiss]{font-size:22px;}
@keyframes scInstallBannerIn{from{transform:translateY(100%);}to{transform:translateY(0);}}
/* Cookie consent banner - fixed bar, shown once until a choice is made (stored in
   localStorage). Sits above the install banner (higher z-index) so the two can't overlap. */
#scCookieBanner{position:fixed;bottom:0;left:0;right:0;background:var(--dark);color:var(--white);box-shadow:0 -4px 16px rgba(0,0,0,.2);padding:14px 20px;display:flex;align-items:center;justify-content:center;gap:14px;flex-wrap:wrap;z-index:700;font-size:14px;text-align:center;}
#scCookieBanner a{text-decoration:underline;color:var(--white);}
#scCookieBanner button{cursor:pointer;font-family:inherit;}
.hero{text-align:center;padding:8px 0 2px;}
.hero h1{font-family:var(--brand-font);font-size:60px;font-weight:800;letter-spacing:1px;margin:0 0 12px;}
.hero p{color:var(--gray);font-size:21px;max-width:600px;margin:0 auto;}
.hero-sub{font-size:23px;font-weight:800;color:var(--dark);margin:0 auto 6px;}
.hero-sub2{font-size:19px;font-weight:600;color:var(--gray);margin:0 auto;}
/* "Weekly Tip from the Expert" floating card: replaces the old "משפט השבוע" quote box.
   Subtle border/shadow makes it appear to float above the page; a small circular avatar +
   name sits at top, the tip itself is shown as a large blockquote-style quote in the middle,
   and a button at the bottom links through to her profile (or the arena when there's no
   specific freelancer attached). */
/* Shrunk down further, per explicit request, so it doesn't push the search box below the
   fold - tighter padding/margins throughout and a smaller quote, while keeping the same
   "floating card with avatar+name, quote, and a button" shape. */
.weekly-tip{position:relative;background:var(--white);border:1px solid #eee2d8;border-radius:14px;padding:32px 20px 30px;max-width:680px;margin:6px auto 10px;text-align:center;box-shadow:0 6px 18px rgba(154,142,129,.18);}
/* Kicker moved into the top-right corner of the box as a plain colored label (no pill/
   background behind it anymore), sized up slightly - per explicit request. */
.weekly-tip-kicker{position:absolute;top:12px;right:18px;font-size:12px;font-weight:800;letter-spacing:.5px;text-transform:uppercase;color:var(--rose-dark);}
.weekly-tip-person{display:flex;align-items:center;justify-content:center;gap:6px;margin:8px 0 2px;}
.weekly-tip-avatar{width:26px;height:26px;border-radius:50%;object-fit:cover;background:var(--rose);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:11px;flex-shrink:0;}
.weekly-tip-name{font-weight:800;color:var(--dark);font-size:13px;}
.weekly-tip-quote{position:relative;font-size:14.5px;line-height:1.45;font-style:italic;color:var(--dark);margin:4px auto 6px;padding:0 22px;max-width:520px;}
.weekly-tip-quote::before{content:"“";font-size:26px;font-family:Georgia,"Times New Roman",serif;color:var(--rose-dark);opacity:.5;position:absolute;top:-8px;right:-2px;line-height:1;}
.weekly-tip-quote::after{content:"”";font-size:26px;font-family:Georgia,"Times New Roman",serif;color:var(--rose-dark);opacity:.5;position:absolute;bottom:-14px;left:-2px;line-height:1;}
/* Attribution (business name | field) moved into the bottom-left corner - per explicit
   request - out of normal document flow so it doesn't push other content around. Now the
   attribution itself is the link straight to her profile (replacing the old separate
   "לצפייה בפרופיל שלה" button) - per explicit request, clicking the name or field takes you
   there directly. */
.weekly-tip-attr{position:absolute;bottom:12px;left:18px;font-size:11.5px;color:var(--gray);font-weight:700;}
.weekly-tip-attr:hover{text-decoration:underline;color:var(--rose-dark);}
.weekly-tip-btn{display:inline-block;background:var(--rose);color:#fff !important;font-weight:700;padding:5px 16px;border-radius:20px;font-size:12.5px;}
.weekly-tip-btn:hover{background:var(--rose-dark);}
/* Small "like the weekly quote" button - a tiny heart icon + running count, open to any
   visitor (not just logged-in customers/freelancers). Pinned to the bottom-right corner of
   the card (mirroring .weekly-tip-attr's bottom-left placement), per explicit request - out
   of normal document flow so it doesn't get pushed around by quote length. */
.weekly-tip-like{position:absolute;bottom:12px;right:18px;display:inline-flex;align-items:center;gap:4px;background:transparent;border:1px solid var(--rose);border-radius:16px;padding:3px 12px;font-size:13px;font-weight:700;color:var(--rose-dark);cursor:pointer;}
.weekly-tip-like:disabled{cursor:default;opacity:.9;}
.weekly-tip-like.liked{background:#FBF3EC;}
.weekly-tip-like-icon{font-size:15px;line-height:1;}
/* Heart-reaction button at the bottom of a story page/panel (see storyDetailHtml in
   server.js + scLikeStory above) - same visual language as the weekly-tip like above, just
   inline/centered instead of absolutely positioned since it sits at the end of the story text. */
.story-like-btn{display:inline-flex;align-items:center;gap:6px;background:transparent;border:1px solid var(--rose);border-radius:18px;padding:7px 18px;font-size:14px;font-weight:700;color:var(--rose-dark);cursor:pointer;margin:18px 0;}
.story-like-btn:disabled{cursor:default;opacity:.9;}
.story-like-btn.liked{background:#FBF3EC;}
.story-like-icon{font-size:16px;line-height:1;}
/* "הזירה" - עמוד קהילה מודגש: כותרת בגרדיאנט בולט, וכל אחד מ-3 החלקים הגדולים מסומן
   בפס עליון עבה בצבע הזירה, כדי שהעמוד יבלוט בבירור מול שאר האתר הרך יותר. */
/* Hero box shrunk down significantly (it used to be a huge, mostly-empty block) and given
   a softer background; a handful of loosely-scattered, low-opacity decorative icons (question
   marks, a poll/chart glyph, a lightbulb) hint at the 3 sections below without competing with
   the title text. */
.arena-hero{position:relative;overflow:hidden;background:linear-gradient(135deg,var(--arena),var(--arena-dark));color:#fff;border-radius:14px;padding:18px 24px;text-align:center;margin-bottom:26px;}
.arena-hero h1{position:relative;z-index:1;margin:0 0 4px;font-size:24px;font-weight:800;}
.arena-hero p{position:relative;z-index:1;margin:0;font-size:14px;opacity:.95;}
.arena-hero-deco{position:absolute;inset:0;pointer-events:none;z-index:0;}
.arena-hero-deco span{position:absolute;opacity:.18;font-size:26px;color:#fff;}
.arena-hero-deco span:nth-child(1){top:8%;right:6%;font-size:30px;transform:rotate(-12deg);}
.arena-hero-deco span:nth-child(2){bottom:10%;right:16%;font-size:20px;transform:rotate(8deg);}
.arena-hero-deco span:nth-child(3){top:12%;left:8%;font-size:24px;transform:rotate(10deg);}
.arena-hero-deco span:nth-child(4){bottom:14%;left:20%;font-size:22px;transform:rotate(-8deg);}
.arena-hero-deco span:nth-child(5){top:44%;left:2%;font-size:18px;transform:rotate(6deg);}
/* 3 big horizontal tab buttons (right-to-left, matching the site's RTL flow) instead of the
   3 sections all showing at once stacked vertically - clicking a button reveals just that
   section below (see scArenaShowTab in the shared script block). */
.arena-tabs{display:flex;gap:14px;margin-bottom:28px;}
/* Each tab is now a bigger illustrated card: a large icon, then the (un-numbered) title,
   then a short explanatory subtitle - rather than the old plain numbered text button. */
.arena-tab-btn{flex:1;display:flex;flex-direction:column;align-items:center;gap:6px;background:var(--white);border:2px solid var(--arena-light);border-radius:14px;padding:22px 14px;font-weight:800;line-height:1.4;color:var(--arena-dark);cursor:pointer;font-family:inherit;text-align:center;box-shadow:0 2px 10px rgba(0,0,0,.05);transition:background .15s ease,border-color .15s ease,color .15s ease;}
.arena-tab-btn:hover{border-color:var(--arena);}
.arena-tab-btn.active{background:var(--arena);color:#fff;border-color:var(--arena-dark);}
.arena-tab-btn.active .arena-tab-sub{color:#fff;opacity:.9;}
.arena-tab-icon{font-size:40px;line-height:1;margin-bottom:2px;}
.arena-tab-title{font-size:18px;font-weight:800;}
.arena-tab-sub{display:block;font-size:12.5px;font-weight:500;color:var(--gray);line-height:1.5;}
@media (max-width:720px){.arena-tabs{flex-direction:column;}}
.arena-section{background:var(--white);border-top:6px solid var(--arena);border-radius:14px;padding:26px 24px;margin-bottom:32px;box-shadow:0 2px 14px rgba(0,0,0,.06);}
.arena-section h2{color:var(--arena-dark);margin-top:0;font-size:26px;}
.arena-disclaimer{margin:-6px 0 14px;font-size:10.5px;color:var(--gray);text-align:center;opacity:.8;}
.arena-card{background:var(--arena-light);border-radius:10px;padding:16px 18px;margin-top:14px;}
.arena-card .muted{color:var(--gray);}
.btn-arena{display:inline-block;background:var(--arena);color:#fff;padding:11px 24px;border-radius:22px;border:1.5px solid var(--arena-dark);font-size:15px;font-weight:700;cursor:pointer;font-family:inherit;}
.btn-arena:hover{background:var(--arena-dark);}
.badge-arena{background:var(--arena);}
.arena-toggle{background:none;border:none;color:var(--arena-dark);font-weight:700;cursor:pointer;padding:4px 0;font-size:14px;}
.arena-answers{display:none;margin-top:10px;border-top:1px dashed #d8b9c8;padding-top:10px;}
.arena-answer{margin-bottom:10px;padding-bottom:10px;border-bottom:1px solid #eee1e7;}
.arena-answer:last-child{border-bottom:none;}
/* Clear visual hierarchy: the question/consultation itself is bold and larger; the meta line
   (who + when) is small and muted right beneath it; an answer/reply is a clearly readable
   size but never as bold/emphasized as the question, with its own author+timestamp line. */
.arena-question-text{margin:8px 0 2px;font-weight:800;font-size:17px;color:var(--dark);}
.arena-meta{margin:0 0 6px;font-size:12.5px;color:var(--gray);}
.arena-answer-author{font-weight:700;color:var(--arena-dark);}
.arena-answer-text{margin:4px 0 0;font-size:14.5px;font-weight:400;color:var(--dark);}
.poll-option-row{display:flex;align-items:center;gap:10px;margin-top:8px;}
.poll-bar-wrap{flex:1;background:#eee1e7;border-radius:8px;overflow:hidden;height:26px;position:relative;}
.poll-bar-fill{background:var(--arena);height:100%;border-radius:8px 0 0 8px;transition:width .3s ease;}
/* White text so it stays readable over the filled (dark bordo) portion of the bar - per
   explicit request, the previous dark text was unreadable there. The label spans the FULL
   width (filled + unfilled), so plain white alone would go unreadable over the light-pink
   unfilled portion instead - the dark outline (via layered text-shadow) keeps it legible on
   both backgrounds at once, without needing to split the label into two separately-colored
   pieces. */
.poll-bar-label{position:absolute;inset:0;display:flex;align-items:center;padding:0 10px;font-size:13px;font-weight:700;color:#fff;text-shadow:-1px -1px 0 rgba(0,0,0,.55),1px -1px 0 rgba(0,0,0,.55),-1px 1px 0 rgba(0,0,0,.55),1px 1px 0 rgba(0,0,0,.55),0 0 4px rgba(0,0,0,.35);}
/* Result bars are clickable buttons once a voter's own choice is known (see pollCardHtml/
   POST /arena/poll/:id/vote) so she can switch her answer - this just marks which bar is
   currently hers. */
.poll-option-selected .poll-bar-wrap{outline:3px solid var(--arena-dark);outline-offset:2px;}
/* "הזירה" nav button: pinned to the far (visual) left edge of the header via an auto
   inline-start margin (absorbs all remaining row space on its own row), and colored with the
   requested #cfa193 instead of the arena page's own deep-rose accent color. */
/* "הזירה" now sits inline within the main nav flow (not pinned to the edge) but stays visually
   distinct via a gradient badge treatment, rather than the plain pill it used to have. */
.nav-link-arena{background:linear-gradient(135deg,#cfa193,#a6265b);color:#fff !important;border-radius:8px;padding:6px 12px !important;font-weight:800;box-shadow:0 2px 8px rgba(166,38,91,.3);border-color:transparent !important;}
.nav-link-arena:hover, .nav-link-arena.nav-active{background:linear-gradient(135deg,#b98576,#7c1743);box-shadow:0 2px 10px rgba(166,38,91,.45);}
.search-box{background:var(--white);border-radius:14px;padding:16px 22px;max-width:680px;margin:6px auto 14px;box-shadow:0 2px 14px rgba(0,0,0,.06);}
/* Story-of-the-week banner: sized/aligned to the same 680px centered column as the search box
   and weekly-tip card above/below it, instead of the old small right-floated pill badge that
   didn't line up with the rest of the page content. */
.story-of-week-banner{display:block;background:var(--rose-dark);color:#fff !important;text-decoration:none;font-size:14px;font-weight:700;text-align:center;padding:8px 20px;border-radius:12px;max-width:680px;margin:0 auto 10px;box-shadow:0 2px 10px rgba(0,0,0,.06);}
.story-of-week-banner:hover{background:var(--rose);}
/* Dismissible "story of the week updated" notice - floats on the left side of the home page
   (opposite the RTL reading direction, so it doesn't compete with the main content flow).
   Shown once per customer via localStorage, keyed to the current story's id so it naturally
   re-appears the next time the featured story rotates to a different freelancer. */
.story-notice{position:fixed;left:16px;bottom:16px;max-width:270px;background:var(--white);border:1px solid #eee2d8;border-radius:14px;box-shadow:0 10px 28px rgba(0,0,0,.16);padding:16px 16px 14px;z-index:600;text-align:right;}
.story-notice-close{position:absolute;top:8px;left:10px;background:none;border:none;font-size:16px;color:var(--gray);cursor:pointer;line-height:1;}
.story-notice-text{margin:0 0 8px;font-size:13.5px;line-height:1.5;color:var(--dark);padding-left:14px;}
.story-notice-link{font-weight:700;font-size:13px;color:var(--rose-dark);text-decoration:underline;}
@media (max-width:640px){.story-notice{left:10px;right:10px;bottom:10px;max-width:none;}}
/* Small decorative visual element for the "צרי קשר" page. */
.contact-hero{text-align:center;margin-bottom:4px;}
.contact-hero-icon{display:inline-flex;align-items:center;justify-content:center;width:84px;height:84px;border-radius:50%;background:linear-gradient(135deg,var(--rose),var(--rose-dark));font-size:40px;box-shadow:0 8px 22px rgba(154,142,129,.35);}
/* Bullet lists with a flower/emoji marker: each <li> is a flex row of [icon][text] so that when
   the text wraps to a second line, the continuation lines up under the text (after the emoji)
   instead of restarting from the line's own right edge - a proper hanging indent. */
.bullet-list li{display:flex;align-items:flex-start;gap:8px;margin-bottom:10px;}
.bullet-list .bullet-icon{flex-shrink:0;}
.search-row{display:flex;gap:12px;flex-wrap:wrap;}
/* :not([type=checkbox]) - without this, the home-visit filter checkbox (a plain <input
   type=checkbox> sitting inside a .search-row alongside the real search/select inputs) was
   also picking up flex:1;min-width:160px meant for the text/select fields, stretching the
   checkbox itself far wider than its native size and pushing a big visible gap between it and
   its own label text - per explicit bug report. */
.search-row select, .search-row input:not([type=checkbox]){flex:1;min-width:160px;}
.search-row .city-autocomplete{flex:1;min-width:160px;}
/* ----- חיפוש ידידותי (עמוד /search): תיבה גדולה, הצעות, כפתורי תחומים, סינונים מתקפלים, תגיות פעילות ----- */
.sc-s-box{max-width:460px;padding:16px 20px;text-align:center;}
.sc-s-box input[type=text],.sc-s-box select{height:38px;box-sizing:border-box;}
.sc-s-label{display:block;flex:0 0 auto;font-weight:800;font-size:18px;margin:0;color:var(--dark);white-space:nowrap;}
.sc-s-label-sm{font-size:15px;}
.sc-s-main{display:flex;gap:10px;align-items:center;}
.sc-s-inputwrap{position:relative;flex:1 1 auto;min-width:0;}
.sc-s-inputwrap input{font-size:15px;padding:0 14px;border-radius:10px;border:1.5px solid var(--rose);}
.sc-s-actions{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:10px;}
.sc-s-actions .sc-s-toggles{margin-top:0;}
.sc-s-go{height:38px;display:inline-flex;align-items:center;justify-content:center;border-radius:10px;padding:0 22px;font-size:15px;white-space:nowrap;box-shadow:none;border-width:1px;}
.sc-s-suggest{position:absolute;top:100%;right:0;left:0;z-index:60;background:var(--white);border:1px solid #ddd3c4;border-radius:12px;box-shadow:0 10px 28px rgba(0,0,0,.16);margin-top:4px;max-height:340px;overflow:auto;}
.sc-s-opt{display:flex;gap:10px;align-items:center;justify-content:flex-start;text-align:right;padding:9px 14px;cursor:pointer;font-weight:600;font-size:14.5px;border-bottom:1px solid #f0e8de;min-height:40px;}
.sc-s-opt:last-child{border-bottom:0;}
.sc-s-opt small{color:var(--gray);font-weight:500;opacity:.85;}
.sc-s-opt:hover, .sc-s-opt[aria-selected="true"]{background:var(--cream);}
.sc-s-loc{display:flex;gap:8px;align-items:center;justify-content:space-between;margin-top:10px;}
.sc-s-near{flex:0 0 auto;height:38px;display:inline-flex;align-items:center;white-space:nowrap;padding:0 12px;font-size:13px;border-radius:10px;box-shadow:none;border-width:1px;}
.sc-s-loc .city-autocomplete{flex:1 1 100px;max-width:140px;min-width:0;}
.sc-s-loc .city-autocomplete-list{min-width:170px;right:0;left:auto;text-align:right;}
.sc-s-loc select{flex:0 0 auto;min-width:0;width:auto;padding:0 6px;font-size:13px;border-radius:10px;}
.sc-s-loc input{padding:0 10px;font-size:14px;border-radius:10px;}
.sc-s-chips{display:flex;gap:6px;justify-content:safe center;overflow-x:auto;padding:6px 2px 8px;margin-top:8px;scrollbar-width:thin;-webkit-overflow-scrolling:touch;}
.sc-s-chip{flex:0 0 auto;display:inline-flex;align-items:center;gap:5px;padding:3px 11px;min-height:30px;border-radius:999px;border:1px solid #ddd3c4;background:var(--white);color:var(--dark) !important;font-weight:700;font-size:13px;text-decoration:none;white-space:nowrap;}
.sc-s-chip:hover{border-color:var(--rose-dark);background:var(--cream);}
.sc-s-chip.active{background:var(--rose-dark);border-color:var(--rose-dark);color:#fff !important;}
.sc-s-subchips{margin-top:0;}
.sc-s-subchips .sc-s-chip{font-size:13px;padding:3px 11px;min-height:30px;font-weight:600;}
.sc-s-more{margin-top:6px;border-top:1px solid #efe6db;padding-top:4px;}
.sc-s-more summary{cursor:pointer;font-weight:700;color:var(--rose-dark);min-height:44px;display:flex;align-items:center;gap:6px;list-style:none;}
.sc-s-more summary::-webkit-details-marker{display:none;}
.sc-s-more summary::after{content:"▾";margin-inline-start:4px;}
.sc-s-more[open] summary::after{content:"▴";}
/* מתגי סינון מהירים (הטבה / מגיעה עד הבית) - בולטים מתחת לתיבת החיפוש; לחיצה מפעילה את הסינון מיד. */
.sc-s-toggles{display:flex;gap:8px;flex-wrap:nowrap;justify-content:flex-start;margin-top:12px;}
.sc-s-view{display:flex;align-items:center;justify-content:center;gap:6px;flex-wrap:wrap;margin:0 auto 12px;}
.sc-s-view-label{font-size:13px;font-weight:700;color:var(--gray);}
.sc-s-view .view-btn{width:auto;height:auto;padding:4px 14px;border-radius:999px;border:1px solid #ddd3c4;background:var(--white);color:var(--dark);font-family:inherit;font-size:13px;font-weight:700;}
.sc-s-view .view-btn:hover{background:var(--cream);}
.sc-s-view .view-btn.active{background:var(--rose-dark);border-color:var(--rose-dark);color:#fff;}
.sc-s-toggle{display:inline-flex;margin:0;cursor:pointer;width:auto;}
.sc-s-toggle input{position:absolute;opacity:0;width:1px;height:1px;margin:0;}
.sc-s-toggle span{display:inline-flex;align-items:center;gap:6px;padding:0 12px;height:38px;box-sizing:border-box;border-radius:10px;border:1px solid var(--rose-dark);background:var(--white);color:var(--rose-dark);font-weight:700;font-size:13px;white-space:nowrap;}
.sc-s-toggle:hover span{background:var(--cream);}
.sc-s-toggle input:checked + span{background:var(--rose-dark);color:#fff;}
.sc-s-toggle input:checked + span::before{content:"✓";font-weight:900;}
.sc-s-toggle input:focus-visible + span{outline:3px solid #7a6a5c;outline-offset:2px;}
.sc-s-status{max-width:820px;margin:8px auto 14px;display:flex;gap:8px;flex-wrap:wrap;align-items:center;justify-content:center;}
.sc-s-count{font-weight:800;margin-inline-end:4px;}
.sc-s-tag{display:inline-flex;align-items:center;gap:4px;padding:4px 6px 4px 12px;border-radius:999px;background:var(--white);border:1px solid #ddd3c4;font-weight:600;font-size:14px;}
.sc-s-tag a{color:var(--dark) !important;text-decoration:none;font-weight:800;min-width:28px;min-height:28px;display:inline-flex;align-items:center;justify-content:center;border-radius:50%;}
.sc-s-tag a:hover{background:var(--cream);}
.sc-s-clear{font-weight:700;color:var(--rose-dark) !important;text-decoration:underline;padding:4px 6px;}
.sc-s-empty{max-width:560px;margin:10px auto;text-align:center;}
.sc-s-empty-title{font-size:20px;font-weight:800;margin:0 0 4px;}
.sc-s-empty-actions{display:flex;gap:10px;flex-wrap:wrap;justify-content:center;margin-top:12px;}
@media (max-width:480px){
  .sc-s-box{padding:14px 12px;}
  .sc-s-main{flex-direction:column;align-items:stretch;gap:6px;}
  .sc-s-label{text-align:right;}
  .sc-s-inputwrap input{font-size:16px;}
  .sc-s-loc{flex-wrap:wrap;gap:6px 8px;}
  .sc-s-loc .city-autocomplete{flex:1 1 calc(100% - 44px);max-width:none;}
  .sc-s-near{flex:1 1 0;justify-content:center;padding:0 8px;}
  .sc-s-loc select{flex:1 1 100%;font-size:14px;padding:0 8px;}
  .sc-s-actions{flex-direction:column;align-items:stretch;gap:10px;}
  .sc-s-toggles{justify-content:space-between;margin-top:0;}
  .sc-s-toggle{flex:1 1 0;}
  .sc-s-toggle span{width:100%;justify-content:center;padding:0 6px;}
  .sc-s-go{width:100%;font-size:16px;}
}
@media (max-width:400px){.sc-s-near{padding:0 8px;font-size:12.5px;}.sc-s-loc{gap:6px;}}

select, input[type=text], input[type=email], input[type=password], input[type=tel], textarea{
  padding:11px 14px;border:1px solid #ddd3c4;border-radius:8px;font-size:16px;background:var(--white);color:var(--dark);width:100%;font-family:inherit;font-weight:500;
}
textarea{min-height:90px;}
/* "Show password" toggle - injected automatically around every password field site-wide by
   scSetupPasswordToggles() below, so this one CSS block covers all of them with no per-form
   changes needed. .sc-pw-wrap stays block-level (matches the label's own block layout) so the
   input keeps its normal width:100%; the toggle button is absolutely positioned over its
   end-side padding (left, in this RTL site) so it never overlaps the typed text. */
.sc-pw-wrap{display:block;position:relative;}
.sc-pw-toggle{position:absolute;left:6px;top:50%;transform:translateY(-50%);background:none;border:none;font-size:18px;line-height:1;padding:6px;cursor:pointer;color:var(--gray);}
.sc-pw-toggle:hover{opacity:.75;}
label{display:block;font-size:16px;color:var(--dark);margin:16px 0 6px;font-weight:800;}
form .field{margin-bottom:6px;}
.btn{display:inline-block;background:var(--rose);color:var(--white);padding:9px 20px;border-radius:18px;border:1px solid var(--rose-dark);font-size:14.5px;font-weight:600;cursor:pointer;font-family:inherit;box-shadow:none;}
.btn:hover{background:var(--rose-dark);}
.btn-outline{background:transparent;border:1px solid var(--rose);color:var(--rose-dark);}
.btn-small{padding:5px 12px;font-size:13px;border-radius:14px;}
.city-autocomplete{position:relative;}
.city-autocomplete-list{position:absolute;z-index:20;top:100%;right:0;left:0;margin-top:4px;max-height:240px;overflow-y:auto;background:var(--white);border:1px solid #ddd3c4;border-radius:8px;box-shadow:0 4px 14px rgba(0,0,0,.12);}
.city-autocomplete-item{padding:10px 14px;font-size:15px;cursor:pointer;}
.city-autocomplete-item:hover,.city-autocomplete-item.active{background:var(--rose);color:var(--white);}
.city-autocomplete-empty{padding:10px 14px;font-size:14px;color:var(--gray);}
.section-title{font-size:26px;font-weight:700;letter-spacing:0.5px;margin:44px 0 20px;text-align:center;}
.cat-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:14px;}
.cat-card{background:var(--white);border-radius:10px;padding:18px;text-align:center;font-size:16px;font-weight:700;box-shadow:0 2px 8px rgba(0,0,0,.05);}
.cat-card:hover{background:var(--rose);color:var(--white);}
.cat-icon{display:block;font-size:26px;margin-bottom:6px;}
/* Card width tuned so 3 fit per row (instead of 2) on the main content column, including on
   pages with the sidebar sponsor/ad slots eating into that width - the card itself is a touch
   smaller (shorter photo, tighter body padding below) to keep 3-per-row comfortable. */
/* ניתוב מיקום (breadcrumb) - ר' breadcrumbHtml למעלה. אפור/ורוד עדין כדי לא להתחרות עם
   כותרת העמוד שמתחתיו, עם ריווח נוח ללחיצה גם במובייל. */
.breadcrumb{text-align:center;font-size:13.5px;color:#8a8b83;margin:0 0 10px;display:flex;flex-wrap:wrap;justify-content:center;gap:4px;align-items:center;}
.breadcrumb a{color:var(--rose-dark);font-weight:600;text-decoration:none;}
.breadcrumb a:hover{text-decoration:underline;}
.breadcrumb-sep{margin:0 4px;color:#c7c8c0;}
.breadcrumb-current{font-weight:700;color:#5c5d55;}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(175px,1fr));gap:14px;}
/* עטיפה סביב כרטיס "העצמאיות שאהבת" ב-/account + טופס ההערה הפרטית מתחתיו (ר' favCards
   ב-GET /account) - div חיצוני נפרד מהכרטיס עצמו (שהוא <a>) כדי שהטופס לא יהיה מקונן
   בתוך קישור. יושב בתוך .grid כמו כל כרטיס רגיל, ה-grid לא תלוי במבנה הפנימי של הילדים. */
.fav-card-wrap{display:flex;flex-direction:column;gap:6px;}
.fav-note-form{display:flex;flex-direction:column;gap:6px;background:var(--cream);border-radius:10px;padding:8px;}
.fav-note-textarea{width:100%;box-sizing:border-box;resize:vertical;min-height:44px;font-family:inherit;font-size:13px;padding:6px 8px;border-radius:8px;border:1px solid var(--border, #e2d8cf);}
/* "מאגרי קהילה" hub tiles - like .cat-card but roomier (icon + title + one-line description +
   an approved-count pill), one per resource type on the /community landing page. */
.hub-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:20px;}
.hub-card{background:var(--white);border-radius:14px;padding:26px 20px;text-align:center;box-shadow:0 2px 10px rgba(0,0,0,.05);}
.hub-card:hover{background:var(--rose);color:var(--white);}
.hub-card:hover .hub-card-count{background:rgba(255,255,255,.28);}
.hub-card-icon{font-size:38px;display:block;margin-bottom:10px;}
.hub-card-title{font-size:19px;font-weight:800;margin-bottom:6px;}
.hub-card-desc{font-size:13.5px;line-height:1.5;opacity:.9;margin-bottom:12px;min-height:40px;}
.hub-card-count{display:inline-block;font-size:12px;font-weight:700;padding:3px 12px;border-radius:12px;background:var(--rose-dark);color:#fff;}
/* "בלב אחד" (תהילים קהילתי, נוסף 2026-08-26, שונה שם מ"מתחזקות ומחזקות") - שורת סטטיסטיקה
   (ספרים שנסגרו/פרקים שנקראו/שמות לתפילה) + גריד יחידות (ימי השבוע, וגריד קומפקטי יותר של
   150 הפרקים). */
/* ציטוט זכרון בראש העמוד - טיפוגרפיה גדולה ומכובדת, בלי צבעוניות עליזה, לפי ההקשר ההיסטורי
   הכבד של הציטוט (השואה). גופן serif (אם קיים במערכת) לתחושה חגיגית יותר משאר האתר. */
.tehillim-quote{max-width:640px;margin:0 auto 24px;text-align:center;padding:10px 16px 4px;}
.tehillim-quote-text{font-family:Georgia,"Times New Roman",serif;font-size:24px;font-weight:700;line-height:1.4;color:#3a3b35;margin:0;}
.tehillim-quote-attribution{font-size:13.5px;color:#8a8b83;margin:10px 0 0;}
/* גריד 150 הפרקים ארוך מאד - עטוף ב-details/summary ומכווץ כברירת מחדל (לפי בקשה מפורשת
   לצמצם אותו), עם summary בולט וניתן ללחיצה לפתיחה/סגירה. */
.tehillim-chapters-details summary{cursor:pointer;font-weight:700;color:var(--rose-dark);padding:8px 0;list-style:none;}
.tehillim-chapters-details summary::-webkit-details-marker{display:none;}
.tehillim-chapters-details summary::before{content:"▸ ";}
.tehillim-chapters-details[open] summary::before{content:"▾ ";}
.tehillim-stats-row{display:flex;justify-content:center;gap:14px;flex-wrap:wrap;margin:0 0 22px;}
.tehillim-stat{background:var(--white);border-radius:12px;padding:14px 20px;text-align:center;box-shadow:0 2px 10px rgba(0,0,0,.05);min-width:110px;}
.tehillim-stat-num{display:block;font-size:26px;font-weight:800;color:var(--rose-dark);}
.tehillim-stat-label{display:block;font-size:12.5px;color:#8a8b83;margin-top:2px;}
.tehillim-unit{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:10px 12px;border-radius:10px;background:var(--cream);margin-bottom:8px;}
.tehillim-unit-claimed{background:#fbeee7;}
.tehillim-unit-read{background:#eaf3e6;}
.tehillim-unit-label{font-weight:700;font-size:14px;}
.tehillim-unit-status{display:flex;align-items:center;}
.tehillim-chapters-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px;}
.tehillim-chapters-grid .tehillim-unit{margin-bottom:0;padding:8px 10px;flex-direction:column;align-items:flex-start;gap:6px;}
.tehillim-chapters-grid .tehillim-unit-label{font-size:13px;}
.card{background:var(--white);border-radius:14px;overflow:hidden;box-shadow:0 3px 14px rgba(207,161,147,.35);display:flex;flex-direction:column;}
/* Uniform solid accent color (no more diagonal gradient) behind initials/contained logos, so
   every card without a real photo reads as one consistent color instead of a partial-looking
   two-tone blend. */
.card-photo{height:130px;background:var(--rose);display:flex;align-items:center;justify-content:center;color:var(--white);font-size:34px;font-weight:600;}
/* When falling back to a business logo (rather than a real photo), the logo is shown scaled
   DOWN to fit inside the frame (background-size:contain, set inline) rather than cropped to
   fill it like a photo - a white backing keeps transparent-background logos legible. */
.card-photo-logo{background-color:#fff;}
.card-body{padding:14px 16px;flex:1;display:flex;flex-direction:column;text-align:center;gap:2px;}
.card-badges{display:flex;flex-wrap:wrap;gap:6px;justify-content:center;margin:2px 0;}
.badge{display:inline-block;background:var(--rose-dark);color:var(--white);font-size:12px;font-weight:600;padding:3px 10px;border-radius:12px;align-self:flex-start;margin-inline-end:4px;}
.card-badges .badge{align-self:center;margin-inline-end:0;}
.badge-outline{background:transparent;border:1px solid var(--gray);color:var(--gray);}
.badge-leading{background:#8A6B2E;}
.badge-ad{background:transparent;border:1px solid var(--rose-dark);color:var(--rose-dark);}
.card-leading{border:2px solid #D9B36C;box-shadow:0 4px 16px rgba(217,179,108,.35);}
.card-ad{border:1.5px dashed var(--rose-dark);}
.leading-strip{background:linear-gradient(135deg,#FCF3E3,var(--white));border-radius:16px;padding:22px;margin:26px 0;}
/* Compact card layout: bold name+field as the emphasized header, then every other detail
   flows into one centered block (.card-info) with tight line spacing instead of separate
   spaced-out paragraphs and a divider bar between them. */
.card-name{margin:2px 0 0;font-size:18px;font-weight:800;color:#5c5d55;text-align:center;}
/* Category directly under the business name, no icon, then a thin divider in the name's own
   text color, per explicit request. .card-top has a fixed min-height so whatever comes next
   (.card-meta-block: location + years) always starts on the same line across a row of cards,
   regardless of how long any one card's name/category text happens to be. */
.card-top{min-height:72px;}
.card-category{margin:2px 0 0;font-size:13px;font-weight:700;color:var(--gray);}
.card-name-divider{width:34px;height:2px;background:#5c5d55;border-radius:2px;margin:6px auto 0;}
.card-meta-block{margin-top:2px;}
.card-meta-row{display:flex;align-items:center;justify-content:center;gap:4px;font-size:12.5px;font-weight:700;color:var(--gray);margin:2px 0;}
.muted{color:var(--gray);font-size:15px;}
.card-info{margin-top:4px;display:flex;flex-direction:column;flex:1;}
.card-info p, .card-info > div{margin:3px 0;font-size:13px;line-height:1.45;color:var(--gray);}
.card-reviewcount{font-weight:700;color:var(--rose-dark);}
/* Deal is pinned to the bottom of the card regardless of how much content sits above it -
   .card-info is a flex column filling the remaining card height, and margin-top:auto on
   the deal pushes it (and anything after it, like the decorative view-btn) to the end. */
.card-deal{background:#FBF3EC;border:1px dashed var(--rose);border-radius:8px;padding:8px 10px;margin-top:auto !important;font-weight:600;}
/* Fixed-size "🎁 הטבת SheCan" badge (replaces the old variable-length deal text) - always one
   short line, so every card in a row stays the same height no matter how long the real deal
   text underneath is. The real text shows in a small floating tooltip built by
   scSetupDealBadges() below (JS-positioned with position:fixed, not CSS-only, so it isn't
   clipped by .card's own overflow:hidden). */
.card-deal-badge{display:flex;align-items:center;justify-content:center;gap:6px;cursor:pointer;}
.card-deal-badge-logo{height:16px;width:auto;flex-shrink:0;}
#scDealTooltip{position:fixed;display:none;background:#4a4a45;color:#fff;padding:6px 10px;border-radius:8px;font-size:12.5px;font-weight:600;max-width:220px;text-align:center;line-height:1.4;z-index:9999;pointer-events:none;box-shadow:0 4px 14px rgba(0,0,0,.28);}
/* card-field (main category/subcategory), card-desc (bio) and card-view-btn (decorative
   "view profile" pill - the card itself is already the link, so this is visual only, never a
   real nested <a>) all stay hidden by default. This keeps the plain card (home page, deals
   page) exactly as reverted, and only the /search results grid - via its [data-view] wrapper
   below - opts individual pieces back in for the "medium"/"expanded" view modes. */
.card-field, .card-desc, .card-view-btn{display:none;}
#scCardsGrid[data-view="medium"] .card-field,
#scCardsGrid[data-view="expanded"] .card-field{display:block;font-size:14px;font-weight:700;color:var(--gray);margin-top:1px;}
#scCardsGrid[data-view="expanded"] .card-desc{display:block;}
#scCardsGrid[data-view="expanded"] .card-view-btn{display:inline-block;margin-top:8px;pointer-events:none;}
#scCardsGrid[data-view="compact"] .card-badges,
#scCardsGrid[data-view="compact"] .card-info{display:none;}
#scCardsGrid[data-view="compact"]{grid-template-columns:repeat(auto-fill,minmax(115px,1fr));gap:8px;}
#scCardsGrid[data-view="compact"] .card-photo{height:64px;}
#scCardsGrid[data-view="compact"] .card-body{padding:6px 8px;gap:0;}
#scCardsGrid[data-view="compact"] .card-name{font-size:12.5px;margin:0;}
#scCardsGrid[data-view="expanded"]{grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:18px;}
/* The "תצוגה" view-mode switcher on /search - 3 buttons, each with a small CSS-drawn icon
   (not an emoji, so it renders identically everywhere) approximating the requested look:
   2x2 big squares for "מורחבת", 3x3 grid for "בינונית", stacked rows for "קומפקטית". */
.view-toggle{display:flex;align-items:center;gap:5px;}
.view-toggle-label{font-size:12px;font-weight:700;color:var(--gray);margin-inline-end:2px;}
.view-btn{display:flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:8px;border:1.5px solid transparent;background:transparent;cursor:pointer;padding:0;}
.view-btn:hover{background:var(--cream);}
.view-btn.active{border-color:var(--rose-dark);background:var(--cream);}
.view-icon{display:grid;gap:2px;width:15px;height:15px;}
.view-icon i{background:var(--gray);border-radius:1px;display:block;}
.view-icon-expanded{grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr;}
.view-icon-medium{grid-template-columns:1fr 1fr 1fr;grid-template-rows:1fr 1fr 1fr;}
.view-icon-compact{grid-template-columns:1fr;grid-template-rows:repeat(4,1fr);}
.view-icon-compact i{height:2px;align-self:center;}
.deal-box{background:#FBF3EC;border:1px dashed var(--rose);border-radius:8px;padding:12px 14px;margin-top:auto;font-size:15px;font-weight:500;}
.profile-hero{display:flex;gap:26px;flex-wrap:wrap;align-items:center;justify-content:center;text-align:center;background:var(--white);border-radius:16px;padding:28px;box-shadow:0 2px 14px rgba(0,0,0,.05);max-width:520px;margin:0 auto;}
.profile-hero .muted{justify-content:center;}
.profile-photo{width:130px;height:130px;border-radius:50%;background:linear-gradient(135deg,var(--rose),var(--cream));flex-shrink:0;display:flex;align-items:center;justify-content:center;color:var(--white);font-size:44px;font-weight:600;}
/* Compact merged profile section: photo + name/field + נעים להכיר + contact details + deal,
   all in one centered panel instead of three separate spaced-out ones, per explicit request. */
/* No max-width override here (was 480px) - inherits .profile-detail's 520px so every panel
   on the profile page (this merged block, the gallery, the reviews, and the message box)
   lines up on the exact same borders, per explicit request. */
.profile-merged{text-align:center;}
.profile-merged p, .profile-merged .muted{text-align:center;}
.profile-photo-compact{width:92px;height:92px;font-size:32px;margin:0 auto;}
/* Thin divider under the category/field line - inset margins so it doesn't run edge-to-edge,
   per explicit request. Still used on the additional-listing detail page. */
.profile-field-divider{height:1px;background:#000;margin:10px 34px 0;}
/* The freelancer's location/phone/link/email/instagram - each on its own line (bigger,
   bolded text), stacked as a block, every row's icon+text pair aligned so they all start
   from the same point instead of each line being centered separately, per explicit request. */
.profile-detail-list{display:inline-flex;flex-direction:column;margin:8px auto;}
.profile-detail-row{display:flex;align-items:center;gap:8px;font-size:16px;font-weight:800;color:#5c5d55;padding:1px 0;max-width:100%;}
/* overflow-wrap:anywhere (not just word-break) so an unbroken long value - e.g. a full pasted
   URL typed into a free-text field like Instagram - wraps inside its row instead of pushing
   past the card's edge (this is what happened before instagramLinkHtml started shortening
   Instagram specifically to "@handle", and is kept here as a general safety net for any other
   free-text link/value that ends up in one of these rows). */
.profile-detail-row a, .profile-detail-row span{overflow-wrap:anywhere;min-width:0;}
.profile-detail-icon{flex-shrink:0;width:24px;text-align:center;}
.profile-merged-heading{color:var(--gray);font-size:20px;text-align:center;margin:18px 0 8px;}
/* Coupon/deal box on the profile page shrink-wraps to its own content (per explicit request)
   instead of stretching across the whole panel - inline-block lets .profile-merged's
   text-align:center handle the centering, so the gift icon sits snug against the text
   instead of looking spread out across a wide box. */
.deal-box-compact{padding:10px 14px;font-size:14px;margin-top:14px;display:inline-block;max-width:100%;}
/* Redesigned full-profile header (item 2, round 2): horizontal layout - logo on the right,
   business name/years/rating/location beside it (to the logo's left), and contact details
   in their own column further left, everything aligned with icons instead of the old
   fully-centered stacked block. Wraps to a stacked layout on narrow screens. */
.profile-header-row{display:flex;align-items:flex-start;justify-content:space-between;gap:18px;flex-wrap:wrap;text-align:right;margin-top:6px;}
.profile-header-namelogo{display:flex;align-items:flex-start;gap:12px;}
.profile-header-logo{width:88px;height:88px;border-radius:16px;flex-shrink:0;background:linear-gradient(135deg,var(--rose),var(--cream));display:flex;align-items:center;justify-content:center;color:var(--white);font-size:30px;font-weight:600;}
.profile-header-info{min-width:0;}
.profile-header-name{margin:0;font-size:22px;color:#5c5d55;line-height:1.25;}
.profile-header-years{margin-top:4px;font-size:13px;font-weight:700;color:var(--gray);}
.profile-stars-row{margin-top:4px;display:flex;align-items:center;gap:6px;}
.profile-stars-row .stars{color:#D9A441;font-size:16px;letter-spacing:1px;}
.profile-review-count-small{font-size:11.5px;font-weight:700;color:var(--gray);}
.profile-header-location{margin-top:4px;font-size:13.5px;font-weight:700;color:var(--gray);display:flex;align-items:center;gap:4px;}
/* Contact rows pulled in a bit closer together (was gap:7px/row padding:3px) per explicit
   request - still has a little breathing room, just not as loose as before. */
.profile-contact-col{display:flex;flex-direction:column;gap:3px;flex-shrink:1;min-width:150px;max-width:100%;align-items:flex-start;}
.profile-header-desc{text-align:right;font-size:14px;margin:14px 0 0;}
/* Vertical divider between the name/logo/rating block and the contact-details column, in the
   site's established accent/"brown" tone - per explicit request. Hidden once the row wraps to
   a stacked single-column layout on narrow screens, where a vertical line makes no sense. */
.profile-header-divider{width:1px;align-self:stretch;background:var(--rose-dark);flex-shrink:0;}
@media (max-width:720px){.profile-header-divider{display:none;}}
.table-scroll{max-width:100%;overflow-x:auto;border-radius:10px;}
.table-simple{width:100%;border-collapse:collapse;background:var(--white);border-radius:10px;overflow:hidden;}
.table-simple th, .table-simple td{padding:12px 14px;text-align:right;border-bottom:1px solid #eee2d3;font-size:15px;}
.table-simple th{background:var(--rose);color:var(--white);}
.pricing-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:20px;margin:26px 0;}
.price-card{background:var(--white);border-radius:14px;padding:26px;text-align:center;box-shadow:0 2px 12px rgba(0,0,0,.06);}
.price-card.featured{border:2px solid var(--rose);}
.price-card .price{font-size:32px;font-weight:700;color:var(--rose-dark);margin:10px 0;}
.review{background:var(--white);border-radius:12px;padding:16px 18px;margin-bottom:14px;text-align:right;}
.review-header{display:flex;align-items:center;justify-content:flex-start;gap:10px;border-bottom:1px solid #eee2d3;padding-bottom:8px;margin-bottom:10px;}
.review-header .review-name{font-weight:800;}
.review-header{justify-content:space-between;flex-wrap:wrap;}
.review-header .review-stars{white-space:nowrap;}
.review-header .review-stars .stars{color:#D9A441;font-size:16px;letter-spacing:1px;}
.review-header .review-name{font-size:15.5px;line-height:1.35;}
.review-date{font-size:12px;color:#9a8f86;margin-top:6px;}
@media (max-width:720px){.review{padding:14px 14px;}.review-text{font-size:14.5px;line-height:1.7;}}
.review-text{background:var(--cream);border:1px solid #e5ddd0;border-radius:8px;padding:10px 14px;font-size:15px;}
.stars{color:var(--rose-dark);font-size:15px;}
.sc-star-input{display:flex;gap:6px;font-size:30px;justify-content:center;margin:8px 0;line-height:1;}
.sc-star{color:#ddd3c4;cursor:pointer;transition:color .1s;user-select:none;}
.sc-star.sc-star-filled{color:var(--rose-dark);}
.flash{max-width:680px;margin:14px auto;padding:12px 18px;border-radius:8px;font-size:14px;text-align:center;white-space:pre-line;}
.flash-ok{background:#e9f1e8;color:var(--ok);}
.flash-err{background:#f6e6e3;color:var(--danger);border:2px solid var(--danger);font-size:16px;font-weight:700;padding:16px 20px;box-shadow:0 3px 12px rgba(181,69,59,.25);}
.flash-err::before{content:"⚠️ ";}
@keyframes scFlashAttention{0%,100%{transform:translateX(0);}20%{transform:translateX(-6px);}40%{transform:translateX(6px);}60%{transform:translateX(-4px);}80%{transform:translateX(4px);}}
.flash-err.sc-flash-attention{animation:scFlashAttention .5s ease-in-out;}
.panel{background:var(--white);border-radius:14px;padding:22px;margin-bottom:22px;box-shadow:0 2px 10px rgba(0,0,0,.05);}
/* בלוקי "המירוץ" בדף הבית (נוסף 2026-09-09) - מספר גדול ובולט למעלה, כותרת יעד קריאה מתחתיו.
   .race-number-primary - הדגשה נוספת למספר העצמאיות בפרט (בלוק העצמאיות), לפי בקשה מפורשת. */
.race-panel{padding-top:28px;padding-bottom:26px;}
.race-number{display:inline-flex;direction:ltr;align-items:center;justify-content:center;font-size:54px;font-weight:800;line-height:1;color:var(--arena);font-variant-numeric:tabular-nums;}
.race-number-primary{font-size:68px;text-shadow:0 1px 0 rgba(166,38,91,.15);}
.race-number-label{font-size:16px;font-weight:700;color:var(--dark);margin-top:4px;}
.race-goal{font-size:19px;font-weight:700;line-height:1.4;margin:16px 0 8px;}
.race-goal-label{color:var(--arena);font-weight:800;}
.race-details-link{display:inline-block;margin-top:16px;font-size:12.5px;}
.race-leader-link{color:inherit;text-decoration:underline;}
@media (max-width:720px){.race-number{font-size:42px;} .race-number-primary{font-size:52px;}}
/* "גלגל" מתגלגל למספרים בבלוקי המירוץ (odometer) - כל ספרה היא חלון קטן עם רצועת 0-9 שמוסתרת
   מלבד ספרה אחת; מעבר לספרה הבאה מזיז את הרצועה למעלה עם טרנזישן חלק, כך שזה נראה כמו גלגל
   מסתובב שעובר דרך הספרות שבדרך למספר הבא - במקום קפיצה יבשה של הטקסט. ר' animateNumberEntrance
   ו-startLivePolling בסקריפט שבתוך GET /. */
.odometer-digit{display:inline-block;overflow:hidden;height:1em;width:0.62em;position:relative;vertical-align:top;}
.odometer-digit .odometer-strip{display:block;transition:transform .6s cubic-bezier(.25,.46,.45,.94);}
.odometer-digit .odometer-strip span{display:block;height:1em;line-height:1;text-align:center;}
.odometer-static{display:inline-block;}
/* בלוק "מחירי המייסדות" (מחיר מלא מחוק עם פס מול 0 ₪ מודגש) - ר' founderPricingBlockHtml
   ב-server.js. שני כרטיסים זה לצד זה בדסקטופ, נערמים אחד מתחת לשני במובייל. הדגשת ה-0 ₪
   חוזקה לפי בקשה מפורשת 2026-09-14 ("אני רוצה שתדגיש 0 ש"ח עכשיו - ההרשמה כרגע היא בחינם
   לחלוטין!") - נוסף פס/תג ירוק בולט מעל המספר עצמו, וסרט כותרת נוסף מעל כל הבלוק. */
.founder-pricing-freebanner{display:inline-block;background:var(--rose-dark);color:var(--white);font-weight:800;font-size:15px;padding:8px 18px;border-radius:20px;}
.founder-pricing-row{display:flex;gap:14px;margin-top:8px;flex-wrap:wrap;}
.founder-pricing-card{flex:1;min-width:160px;background:var(--cream);border-radius:12px;padding:16px 10px;}
.founder-pricing-name{font-weight:800;font-size:15px;margin-bottom:6px;}
.price-strike{color:var(--gray);text-decoration:line-through;font-size:15px;}
.price-zero-badge{display:inline-flex;flex-direction:column;align-items:center;gap:2px;background:#e9f1e8;border:2px solid var(--ok);border-radius:12px;padding:8px 16px;margin-top:6px;}
.price-zero{color:var(--ok);font-weight:900;font-size:36px;line-height:1;}
.price-zero-sub{color:var(--ok);font-weight:700;font-size:12px;}
/* Admin dashboard: every top-level panel is collapsible (collapsed by default) so a long
   section (lots of reviews, lots of pending items) doesn't force endless scrolling - open
   state is remembered per-panel across visits via localStorage (see scSetupAdminCollapsibles). */
.sc-admin-page .panel > h3{cursor:pointer;user-select:none;display:flex;align-items:center;justify-content:space-between;gap:10px;}
.sc-admin-page .sc-panel-toggle{font-size:22px;line-height:1;color:var(--rose-dark);flex-shrink:0;}
.sc-admin-page .sc-panel-body{margin-top:14px;}
/* Compact "square tiles" menu at the very top of the admin page, one tile per section title -
   lets the whole page open short and scannable instead of a long stack of full-width collapsed
   bars, with a search box to jump straight to a section by title (see scSetupAdminCollapsibles
   in the script below, which builds this from the same panels it makes collapsible). */
.sc-admin-menu{background:var(--white);border-radius:14px;padding:18px 22px 22px;margin-bottom:22px;box-shadow:0 2px 10px rgba(0,0,0,.05);}
.sc-admin-menu-search input{width:100%;max-width:420px;margin-bottom:16px;}
.sc-admin-menu-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px;}
.sc-admin-menu-tile{position:relative;background:var(--cream);border:1.5px solid var(--rose);border-radius:14px;padding:16px 10px;min-height:80px;font-family:inherit;font-size:14px;font-weight:700;color:var(--rose-dark);cursor:pointer;display:flex;align-items:center;justify-content:center;text-align:center;line-height:1.35;transition:background .15s,transform .1s;}
.sc-admin-menu-tile:hover{background:var(--rose);color:var(--white);}
.sc-admin-menu-tile:active{transform:scale(.97);}
.sc-admin-menu-tile.has-badge{border-color:#E0435B;border-width:2px;}
/* Small red notification-style badge showing how many items on this panel need Sapir's
   action (pending freelancer approvals, unread contact messages, etc.) - see the data-badge
   attribute set server-side on specific panels, and how scSetupAdminCollapsibles reads it. */
.sc-admin-menu-badge{position:absolute;top:-9px;right:-9px;background:#E0435B;color:#fff;font-size:12px;font-weight:800;min-width:22px;height:22px;line-height:22px;border-radius:11px;text-align:center;padding:0 5px;box-shadow:0 1px 4px rgba(0,0,0,.3);}
.sc-admin-menu-empty{grid-column:1/-1;text-align:center;color:var(--rose-dark);padding:10px;}
/* Logo cropper modal - shown right after picking a logo file, so freelancers can position/zoom
   into a clean square before it's saved, instead of a stretched/padded source image (e.g. a
   whole A4 page) ending up as-is in their profile. See scSetupLogoCropper. */
.sc-crop-overlay{position:fixed;inset:0;background:rgba(30,20,15,.72);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px;}
.sc-crop-modal{background:var(--white);border-radius:16px;padding:20px;max-width:360px;width:100%;text-align:center;box-shadow:0 10px 40px rgba(0,0,0,.3);}
.sc-crop-modal h4{margin:0 0 4px;}
.sc-crop-modal p.muted{margin:0 0 14px;font-size:14px;}
.sc-crop-canvas-wrap{width:280px;height:280px;margin:0 auto;border-radius:14px;overflow:hidden;background:#eee;cursor:grab;touch-action:none;box-shadow:inset 0 0 0 2px var(--rose);}
.sc-crop-canvas-wrap:active{cursor:grabbing;}
.sc-crop-zoom{width:100%;margin:16px 0 6px;}
.sc-crop-actions{display:flex;gap:10px;margin-top:14px;}
.sc-crop-actions .btn{flex:1;}
.sc-crop-skip{display:block;margin-top:12px;font-size:13px;color:var(--gray);text-decoration:underline;background:none;border:none;cursor:pointer;padding:0;}
.founding-badge{background:#EFE1D8;color:var(--rose-dark);font-size:12px;padding:3px 10px;border-radius:12px;}
/* Referral-contest panels (customer "bring a friend" race + freelancer "bring a business"
   race) - a slightly warmer, bordered panel so the promo stands out a bit from the plain
   white panels around it, without introducing a whole new visual language. */
.referral-promo-panel{background:var(--cream);border:1px solid #eee2d8;text-align:center;}
.referral-prize-list{list-style:none;padding:0;margin:10px auto;max-width:360px;text-align:right;font-size:14px;line-height:1.9;}
.referral-prize-list li{display:flex;align-items:flex-start;gap:8px;}
.referral-link-row{display:flex;gap:8px;max-width:420px;margin:10px auto 0;}
.referral-link-row input{flex:1;}
.referral-status-panel h4{font-size:16px;}
/* The two "how did you hear about us" choices on the freelancer join form - kept compact
   (small text, tight spacing) so the extra field doesn't feel heavy right before the submit
   button, per explicit request. */
.referral-source-choice{margin:10px 0;font-size:13.5px;}
.referral-source-choice label{display:flex;align-items:center;gap:6px;font-weight:600;font-size:13.5px;margin-top:4px;}
.referral-source-choice input[type="text"]{margin-top:4px;font-size:13.5px;padding:6px 10px;}
.site-footer{background:var(--white);border-top:1px solid #e5ddd0;padding:26px 0;margin-top:40px;}
.footer-inner{display:flex;justify-content:space-between;flex-wrap:wrap;gap:10px;color:var(--gray);font-size:15px;}
.footer-links a{margin:0 4px;}
.two-col{display:grid;grid-template-columns:1fr 1fr;gap:24px;}
@media (max-width:720px){.two-col{grid-template-columns:1fr;} .profile-hero{flex-direction:column;text-align:center;}}
.page-with-sidebars{display:flex;gap:20px;align-items:flex-start;direction:rtl;}
.page-with-sidebars .main-col{flex:1;min-width:0;order:2;}
/* The column itself scrolls normally with the page now (not sticky) - sponsor tiles should
   scroll up and out of view like any other content. Only a real paid ad ("מודעה") stays
   pinned in place, via position:sticky on that specific card below (.side-ad-card-pinned),
   not on the whole column, per explicit request. */
.page-with-sidebars .side-col{width:200px;flex-shrink:0;align-self:stretch;}
/* 2026-10-04: העמודות נמתחות לכל אורך הדף, וכל המודעות יושבות בתוך .side-stack שנדבק לחלון בזמן
   הגלילה - כך תמיד רואים מודעות לכל אורך העמוד. אם יש יותר מודעות ממה שנכנס בגובה המסך,
   סקריפט קטן מחליף בין "עמודים" של מודעות כל כמה שניות (ר' scSideAdsRotate בתחתית העמוד). */
.side-stack{position:static;}
.side-stack::-webkit-scrollbar{display:none;}
.side-stack.sc-fade{opacity:0;}
.side-stack .sc-side-hidden{display:none !important;}
.side-mini-mark{display:none;}
.page-with-sidebars .side-col-right{order:1;}
.page-with-sidebars .side-col-left{order:3;}
.side-ad-card{background:var(--white);border-radius:10px;padding:14px;margin-bottom:14px;box-shadow:0 2px 8px rgba(0,0,0,.05);border:1.5px dashed var(--rose-dark);}
.side-ad-card .badge-ad{margin-bottom:4px;}
.side-ad-card h4{margin:6px 0 2px;font-size:15px;font-weight:700;}
.side-ad-card .muted{font-size:13px;}
.side-ad-card-pinned{position:static;}
/* Tiny business photo shown on the sponsor/ad sidebar cards, per explicit request - a small
   round thumbnail sitting beside the text (first in DOM order so it lands on the RIGHT side
   of the text in this RTL layout). Falls back to the default business logo when the business
   has no photo/logo of its own (see cardPhotoHtml/avatarUri in server.js for the same
   fallback used elsewhere) - the row is skipped entirely only in the rare case neither exists.
   background-size:contain (not cover) so a squarish logo never gets awkwardly cropped. */
.side-ad-card-row{display:flex;align-items:center;gap:10px;}
.side-ad-photo-initial{width:38px;height:38px;border-radius:50%;flex-shrink:0;background:var(--rose);color:var(--rose-dark);display:flex;align-items:center;justify-content:center;font-weight:800;font-size:17px;}
.side-ad-photo{width:38px;height:38px;border-radius:50%;flex-shrink:0;background-color:var(--cream);background-size:contain;background-repeat:no-repeat;background-position:center;}
.side-ad-card-text{flex:1;min-width:0;}
.side-ad-card-text h4{margin:0 0 2px;}
@media (max-width:960px){
  /* טלפון/טאבלט: המודעות נשארות בצדדים (לא יורדות למטה) כסמל קטן עם שם העסק מתחתיו */
  .page-with-sidebars{flex-direction:row;gap:6px;}
  .page-with-sidebars .side-col{width:58px;}
  .side-ad-card{padding:7px 2px 6px;margin-bottom:8px;border-radius:12px;border-width:1px;box-shadow:0 1px 4px rgba(0,0,0,.05);text-align:center;}
  .side-ad-card .badge,.side-ad-card .muted{display:none;}
  .side-ad-card-row{flex-direction:column;gap:3px;}
  .side-ad-photo{width:34px;height:34px;box-shadow:0 0 0 1.5px var(--rose-dark);}
  .side-ad-photo-initial{width:34px;height:34px;font-size:15px;}
  .side-ad-card-text{width:100%;}
  .side-ad-card h4,.side-ad-card-text h4{font-size:9.5px;line-height:1.2;font-weight:700;margin:0;padding:0 2px;word-break:break-word;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;}
  .side-ad-card{position:relative;}
  .side-mini-mark{display:block;position:absolute;top:2px;right:6px;font-size:10px;line-height:1;}
}
@media (max-width:480px){
  .page-with-sidebars{gap:4px;}
  .page-with-sidebars .side-col{width:50px;}
  .side-ad-photo,.side-ad-photo-initial{width:30px;height:30px;}
  .side-ad-card h4,.side-ad-card-text h4{font-size:9px;}
}
/* נטפרי: כל כפתורי הסרגל ממורכזים בדיוק באמצע העמוד (הלוגו למעלה, הניווט והחשבון מתחתיו) */
.header-inner.nf-header{display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:6px;}
.nf-header .brand{margin:0 auto;}
.nf-header .main-nav,.nf-header .nav-side{flex:0 0 auto;flex-direction:row;flex-wrap:wrap;justify-content:center;align-items:center;width:100%;margin:0 auto;padding:0;gap:6px;}
/* מובייל: סרגל עליון קומפקטי והרבה יותר מקום לתוכן */
@media (max-width:720px){
  .container{padding-left:12px;padding-right:12px;}
  .header-inner{padding:6px 12px;gap:4px 8px;}
  .main-nav{gap:2px 1px;}
  .main-nav .nav-link,.nav-side .nav-link{font-size:12.5px;padding:4px 7px;}
  .nav-link-arena,.nav-link-cta,.nav-link-community{padding:4px 9px !important;}
  .nav-btn{font-size:13px;padding:5px 10px;}
  .nav-side{gap:4px;}
}
@media (max-width:480px){
  .page-with-sidebars .side-col{width:46px;}
  .side-ad-photo,.side-ad-photo-initial{width:28px;height:28px;}
  .page-with-sidebars{gap:4px;}
}
/* ===== עיצוב חדש (2026-11-01): שורת חיפוש אחת, סרגל תחומים, עסקים מומלצים אופקי ===== */
.page-main{max-width:900px;margin:0 auto;}
.page-main.page-wide{max-width:none;}
.search-box.sc-s-bar{background:transparent;box-shadow:none;border:0;padding:0;max-width:900px;margin:0 auto;text-align:center;}
.sc-s-pill{display:flex;align-items:stretch;background:#fff;border:1px solid #d9cfc3;border-radius:46px;box-shadow:0 6px 22px rgba(120,100,80,.15);max-width:820px;margin:0 auto;position:relative;}
.sc-s-seg{position:relative;flex:1 1 0;min-width:0;text-align:right;padding:9px 24px;display:flex;flex-direction:column;justify-content:center;border-radius:40px;}
.sc-s-seg-q{border-left:1px solid #e6ddd2;border-radius:0 40px 40px 0;}
.sc-s-seg-loc{border-radius:0;}
.sc-s-seg:focus-within{background:var(--white);}
.sc-s-seg label{display:block;font-weight:800;font-size:14px;margin:0 0 1px;line-height:1.3;color:var(--dark);width:auto;}
.sc-s-seg input[type=text]{border:0;background:transparent;padding:0;height:24px;font-size:14.5px;border-radius:0;box-shadow:none;width:100%;outline:none;}
.sc-s-seg .city-autocomplete-list{min-width:230px;text-align:right;right:-16px;left:auto;top:calc(100% + 12px);}
.sc-s-seg-q .sc-s-suggest{top:calc(100% + 12px);right:-8px;left:-8px;text-align:right;}
.sc-s-gobtn{margin:6px;border:0;background:var(--accent);color:#fff;font-family:inherit;font-weight:800;font-size:16px;padding:0 36px;border-radius:40px;cursor:pointer;white-space:nowrap;}
.sc-s-gobtn:hover{background:#74594a;}
.sc-s-note{margin:6px 0 0;font-size:.85rem;text-align:center;}
.sc-s-note:empty{display:none;}
.sc-s-pills{display:flex;flex-wrap:wrap;justify-content:center;align-items:center;gap:8px;margin-top:14px;}
.sc-s-pills .sc-s-toggle span{height:36px;border-radius:999px;padding:0 14px;}
.sc-s-pillbtn{height:36px;padding:0 14px;border-radius:999px;border:1px solid var(--rose-dark);background:var(--white);color:var(--rose-dark);font-family:inherit;font-weight:700;font-size:13px;cursor:pointer;white-space:nowrap;}
.sc-s-pillbtn:hover{background:var(--cream);}
/* (update170) כל הכפתורים בשורה אחת + אייקוני תצוגה (1 / 4 / 9 ריבועים) בסוף אותה שורה */
.sc-s-pills{flex-wrap:nowrap;}
.sc-s-pills.sc-s-pills-wrap{flex-wrap:wrap;}
.sc-s-pills .sc-s-toggle{flex:0 0 auto;}
.sc-s-em{font-weight:400;margin-inline-end:5px;}
.sc-s-pills.sc-s-pills-wrap .sc-s-radius{order:10;flex:1 1 100%;max-width:260px;}
.sc-s-vicons{display:inline-flex;align-items:center;gap:4px;margin-inline-start:4px;padding-inline-start:8px;border-inline-start:1px solid #E6D3CC;}
.sc-s-pills .view-btn.sc-s-vicon{width:32px;height:32px;border-radius:9px;border:1px solid #D9C3BB;background:var(--white);color:#A98B80;flex:0 0 auto;}
.sc-s-pills .view-btn.sc-s-vicon:hover{background:var(--cream);}
.sc-s-pills .view-btn.sc-s-vicon.active{background:var(--rose-dark);border-color:var(--rose-dark);color:#fff;}
@media (max-width:720px){
  .sc-s-pills{gap:4px;margin-inline:clamp(-44px,calc((100% - 358px) / 2),0px);}
  .sc-s-pills.sc-s-pills-wrap .sc-s-radius{margin-inline:44px;flex:0 1 auto;width:calc(100% - 88px);max-width:none;}
  .sc-s-pills .sc-s-toggle span,.sc-s-pills .sc-s-pillbtn,.sc-s-compact .sc-s-pills .sc-s-toggle span,.sc-s-compact .sc-s-pillbtn{height:30px;padding:0 7px;font-size:11.5px;gap:3px;}
  .sc-s-pills-vi .sc-s-em{display:none;}
  .sc-s-vicons{gap:3px;margin-inline-start:1px;padding-inline-start:4px;}
  .sc-s-pills .view-btn.sc-s-vicon{width:27px;height:27px;border-radius:8px;}
  .sc-s-pills .view-btn.sc-s-vicon svg{width:14px;height:14px;}
}
.sc-s-radius{height:36px;width:auto;padding:0 10px;border-radius:999px;font-size:13px;border:1px solid var(--rose-dark);color:var(--rose-dark);background:var(--white);font-weight:700;}
.sc-s-popular{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:10px;}
.sc-s-popular:empty{display:none;}
.sc-s-pop{border:1px solid #d9cfc3;border-radius:999px;padding:4px 14px;font-size:13px;font-weight:600;color:var(--dark) !important;background:var(--white);text-decoration:none;}
.sc-s-pop:hover{background:var(--cream);}
.sc-s-bar .sc-s-more{max-width:820px;margin:10px auto 0;text-align:right;}
.sc-s-bar .sc-s-more summary{justify-content:center;min-height:36px;font-size:13.5px;}
.sc-s-feat-spacer{height:4px;}
.sc-feat{margin:22px 0 8px;}
.sc-feat-title{font-size:17px;margin:0 0 10px;text-align:right;}
.sc-feat-row{display:flex;gap:14px;overflow-x:auto;scroll-snap-type:x proximity;padding:2px 2px 8px;scrollbar-width:thin;}
.sc-feat-card{position:relative;flex:0 0 calc((100% - 42px) / 4);min-width:190px;background:#fff;border-radius:14px;padding:12px;box-shadow:0 2px 8px rgba(0,0,0,.06);border:1px solid #eee5db;text-align:right;color:inherit;text-decoration:none;scroll-snap-align:start;display:block;}
.sc-feat-card:hover{box-shadow:0 6px 16px rgba(0,0,0,.12);}
.sc-feat-img{height:84px;border-radius:10px;background-color:#e9dfd3;background-position:center;background-repeat:no-repeat;margin-bottom:8px;display:flex;align-items:center;justify-content:center;font-size:30px;font-weight:800;color:var(--rose-dark);}
.sc-feat-card b{display:block;font-size:14.5px;line-height:1.4;}
.sc-feat-card small{color:#8c857b;font-size:12.5px;line-height:1.4;display:block;}
.sc-feat-tag{position:absolute;top:19px;right:19px;background:var(--accent);color:#fff;font-size:11px;font-weight:700;border-radius:20px;padding:1px 9px;z-index:1;line-height:1.6;}
.sc-feat-deal{right:auto;left:19px;background:#fff;color:var(--accent);border:1px solid var(--accent);}
.cat-bar{position:relative;background:var(--white);border-bottom:1px solid #e5ddd0;z-index:9;}
.cat-bar-inner{display:flex;flex-wrap:wrap;justify-content:center;gap:0 2px;}
.cat-btn{background:none;border:0;border-bottom:3px solid transparent;padding:8px 10px;font-family:inherit;font-weight:700;font-size:13.5px;line-height:1.5;color:var(--dark);cursor:pointer;max-width:155px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:inline-flex;align-items:center;gap:4px;}
.cat-btn:hover,.cat-btn.on{color:var(--accent);border-bottom-color:var(--accent);}
.cat-caret{font-size:10px;opacity:.7;}
.cat-mega{position:absolute;top:100%;right:0;left:0;background:#fff;box-shadow:0 14px 34px rgba(0,0,0,.18);border-top:1px solid #eee;}
.cat-mega-inner{display:flex;gap:30px;padding-top:18px;padding-bottom:20px;align-items:flex-start;}
.cat-col{flex:1;display:flex;flex-direction:column;text-align:right;min-width:0;}
.cat-col a{padding:5px 0;font-size:14px;color:#55564e;text-decoration:none;}
.cat-col a:hover{color:var(--accent);text-decoration:underline;}
.cat-col h4{margin:0 0 6px;font-size:14px;color:var(--accent);}
.cat-col .cat-all{font-weight:800;color:var(--accent);margin-top:4px;}
.cat-feat{flex:0 0 220px;}
.cat-feat .sc-feat-card{min-width:0;box-shadow:none;}
@media (min-width:721px){.sc-s-chips-cats{display:none;}}
@media (max-width:720px){
  .cat-bar{display:none;}
  .sc-feat-card{flex-basis:150px;min-width:150px;padding:9px;}
  .sc-feat-img{height:64px;}
  .sc-feat-tag{top:15px;right:15px;font-size:10px;}
  .sc-feat-deal{left:15px;right:auto;}
}
@media (max-width:640px){
  .sc-s-pill{flex-direction:column;border-radius:18px;}
  .sc-s-seg,.sc-s-seg-q,.sc-s-seg-loc{border-radius:0;border-left:0;padding:10px 16px;}
  .sc-s-seg-q{border-bottom:1px solid #eee;border-radius:18px 18px 0 0;}
  .sc-s-gobtn{margin:10px;padding:12px;font-size:16px;}
  .sc-s-seg .city-autocomplete-list{right:-8px;min-width:200px;}
}
.sc-fold{max-width:680px;margin:10px auto;}
.sc-fold>summary{cursor:pointer;list-style:none;text-align:center;font-weight:800;font-size:14.5px;color:var(--rose-dark);padding:8px 14px;border:1px solid #e1d6c9;border-radius:999px;background:var(--white);}
.sc-fold>summary::-webkit-details-marker{display:none;}
.sc-fold>summary::after{content:" ▾";}
.sc-fold[open]>summary::after{content:" ▴";}
.sc-fold[open]>summary{margin-bottom:10px;}
/* ===== (update166) האתר בסגנון "סי שף": כותרת נקייה (לוגו בימין + עיגול תפריט), ברכה, משפט השראה ועיגולי ניווט ===== */
.site-header-sticky.sc-h3-wrap{position:static;}
.site-header.sc-h4{background:transparent;backdrop-filter:none;-webkit-backdrop-filter:none;border-bottom:0;box-shadow:none;position:relative;z-index:20;}
.sc-h3-wordmark{font-family:"Rubik","Heebo",sans-serif;font-size:38px;font-weight:800;color:#A67D72;letter-spacing:-.5px;line-height:1;}
.sc-h3-wordmark span{color:#5D5E56;}
.sc-h3-menu{width:40px;height:40px;padding:0;border-radius:50%;background:#fff;border:2.5px solid #C9A9A0;color:#A67D72;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;box-shadow:inset 0 0 0 3px #fff,inset 0 0 0 4.5px #EBDDD4;}
.sc-h3-menu:hover{background:#fff7f0;}
.sc-h4 .sc-mobile-menu:not([hidden]){display:flex;flex-direction:column;position:absolute;top:calc(100% - 2px);right:22px;width:270px;max-height:calc(100vh - 140px);overflow:auto;background:#fff;border:2px solid #E6DDD5;border-radius:22px;box-shadow:0 14px 34px rgba(138,100,86,.18);padding:8px 14px 12px;z-index:60;}
.sc-h4 .sc-mobile-menu a,.sc-h4 .sc-mobile-menu button{display:block;padding:9px 6px;font-size:15.5px;font-weight:700;color:var(--dark);border:0;border-bottom:1px solid #f0e8de;background:none;text-align:right;font-family:inherit;cursor:pointer;width:100%;}
.sc-h4 .sc-mobile-menu-account{display:flex;flex-wrap:wrap;gap:8px;padding:10px 0 4px;}
.sc-h4 .sc-mobile-menu-account a{width:auto;border:1px solid #e1d6c9;border-radius:12px;padding:7px 12px;font-size:14px;}
.sc-h4 .sc-mm-label{padding:10px 6px 2px;font-size:12.5px;font-weight:800;color:var(--rose-dark);}
.sc-bn-home{display:none !important;}
.sc-home2{max-width:760px;margin:0 auto;padding:6px 0 34px;}
.sc-h3-circles{display:flex;flex-wrap:wrap;justify-content:center;gap:24px 24px;margin:28px auto 6px;max-width:600px;}
.sc-h3-c{display:flex;flex-direction:column;align-items:center;gap:8px;width:120px;text-decoration:none;color:#8F6F68;}
.sc-h3-ring{width:100px;height:100px;border-radius:50% 48% 52% 50% / 49% 52% 48% 51%;background:#fff;color:#B08478;display:flex;align-items:center;justify-content:center;border:4px solid #C3A199;box-shadow:inset 0 0 0 5px #fff,inset 0 0 0 6.5px #EBDDD4,0 6px 14px rgba(138,100,86,.10);transition:transform .15s ease;}
.sc-h3-c:nth-child(even) .sc-h3-ring{border-radius:48% 52% 50% 50% / 52% 48% 51% 49%;}
.sc-h3-c:hover .sc-h3-ring{transform:translateY(-3px) rotate(-2deg);}
.sc-h3-clabel{font-size:17px;font-weight:600;text-align:center;line-height:1.2;}
.sc-h3-c-cta .sc-h3-ring{background:#fff7f0;border-color:#cfa193;color:#8a5240;box-shadow:inset 0 0 0 5px #fff7f0,inset 0 0 0 6.5px #EBCFC3,0 4px 0 #E2C3B7,0 8px 16px rgba(138,100,86,.12);}
.sc-h3-c-cta .sc-h3-clabel{color:#8a5240;font-weight:800;}
.sc-h2-sec{margin:34px auto 0;max-width:700px;}
.sc-h2-sec-head{display:flex;align-items:baseline;justify-content:space-between;gap:10px;margin-bottom:14px;}
.sc-h2-sec h2{margin:0;font-size:24px;font-weight:800;color:#7A5F55;}
.sc-h2-cats,.sc-h2-more{max-width:700px;margin:8px auto 0;}
.sc-h2-cats>summary,.sc-h2-more>summary{cursor:pointer;list-style:none;text-align:center;font-weight:700;font-size:14px;color:#9A7E75;padding:6px 10px;border:0;background:transparent;}
.sc-h2-cats>summary::-webkit-details-marker,.sc-h2-more>summary::-webkit-details-marker{display:none;}
.sc-h2-cats>summary::after,.sc-h2-more>summary::after{content:" ▾";}
.sc-h2-cats[open]>summary::after,.sc-h2-more[open]>summary::after{content:" ▴";}
.sc-h2-more[open]>summary{margin-bottom:14px;}
.sc-h2-cats .cat-grid{margin-top:14px;display:grid;grid-template-columns:repeat(4,1fr);gap:10px;}
.sc-h2-cats .cat-card{background:#fff;border:2px solid #E6DDD5;border-radius:18px;padding:12px 6px;font-size:14px;line-height:1.3;text-align:center;box-shadow:none;}
.sc-h2-cats .cat-icon{display:block;font-size:22px;margin-bottom:2px;}
.sc-h2-end-links{margin:26px 0 0;text-align:center;font-size:15px;color:#6B6C64;}
.sc-h2-end-links a{color:#7A5F55;}
@media (max-width:720px){
  .sc-h3-wordmark{font-size:32px;}
  .sc-h3-menu{width:44px;height:44px;}
  .sc-h4 .sc-mobile-menu:not([hidden]){right:10px;left:auto;width:calc(100vw - 20px);max-width:300px;}
  .sc-h3-circles{gap:16px 6px;margin-top:22px;max-width:none;}
  .sc-h3-c{width:calc(33.33% - 6px);min-width:0;}
  .sc-h3-ring{width:70px;height:70px;border-width:3.5px;}
  .sc-h3-ring svg{width:30px;height:30px;}
  .sc-h3-clabel{font-size:14.5px;}
  .sc-h2-cats .cat-grid{grid-template-columns:repeat(3,1fr);gap:8px;}
  body:has(.sc-bn-home){padding-bottom:0;}
}

/* --- כותרת: לוגו + בס"ד בשמאל, תפריט/פרסום עסק/אזור אישי/מועדפים בימין (update170) --- */
.sc-h4-inner{position:relative;display:flex;flex-direction:row-reverse;align-items:center;justify-content:space-between;padding:12px 14px 8px;}
.sc-h4-brand{display:flex;flex-direction:column;align-items:flex-end;}
.sc-h4-brand{padding-top:0;}
.sc-h4-brand .sc-bsd{position:absolute;top:5px;right:14px;font-size:13px;line-height:1.1;margin:0;}
.sc-h4-nfbrand{font-size:30px;font-weight:800;color:#5D5E56;letter-spacing:.5px;line-height:1.2;padding:8px 0 0;}
.sc-h4-logo{height:84px;width:auto;max-width:300px;object-fit:contain;display:block;}
.sc-h4-logo.sc-h4-logo-def{height:auto;width:auto;max-height:92px;max-width:260px;margin-top:0;}
/* לוגו מרובע (באנר עליון) - מוצג כפס קטן ורחב (חיתוך מרכזי), כדי שלא יתפוס את כל החלק העליון */
.sc-h4-logobox{position:relative;width:176px;height:60px;overflow:hidden;border-radius:12px;display:block;background:#F0E9E3;}
.sc-h4-logobox .sc-h4-logo{position:absolute;left:50%;top:50%;width:320px;height:320px;max-width:none;transform:translate(-50%,-50%);}
.sc-h4-nav{display:none;align-self:center;align-items:center;gap:26px;padding-top:0;}
.sc-h4-nav a{font-size:16px;font-weight:700;color:#7A5F55;padding:6px 2px;border-bottom:2px solid transparent;white-space:nowrap;}
.sc-h4-nav a:hover{border-bottom-color:#B08478;}
@media (min-width:900px){.sc-h4-nav{display:flex;}}
@media (max-width:1100px){.sc-h4-nav{gap:16px;}.sc-h4-nav a{font-size:15px;}}
.sc-h4-actions{display:flex;flex-direction:row-reverse;align-items:center;gap:8px;padding-top:0;}
.sc-h4-fav{position:relative;width:36px;height:36px;border-radius:50%;background:#fff;border:2px solid #E6D3CC;color:#B08478;display:flex;align-items:center;justify-content:center;}
.sc-h4-fav:hover,.sc-h4-my:hover{background:#fff7f0;}
.sc-h4-favn{position:absolute;top:-5px;left:-5px;min-width:18px;height:18px;border-radius:9px;background:#A67D72;color:#fff;font-size:11px;font-weight:800;display:flex;align-items:center;justify-content:center;padding:0 4px;}
.sc-h4-my{display:inline-flex;align-items:center;gap:5px;height:36px;padding:0 13px;border-radius:999px;background:#fff;border:2px solid #E6D3CC;color:#7A5F55;font-weight:700;font-size:13.5px;white-space:nowrap;}
.sc-h4-my svg{width:18px;height:18px;}
.sc-h4-pub{display:inline-flex;align-items:center;gap:5px;height:36px;padding:0 15px;border-radius:999px;background:linear-gradient(#9B7266,#76594E);color:#fff !important;font-weight:800;font-size:14px;box-shadow:0 2px 0 #5A443B;white-space:nowrap;}
.sc-h4-pub:hover{background:linear-gradient(#8f6659,#6c5147);}
/* --- עמודת האפשרויות בעיגולים (דסקטופ רחב): נגללת, נדבקת בגלילה --- */
.sc-rail{display:none;}
.sc-rail-c{width:96px;display:flex;flex-direction:column;align-items:center;gap:5px;color:#8F6F68;background:none;border:0;cursor:pointer;font-family:inherit;text-decoration:none;padding:0;}
.sc-rail-ring{width:66px;height:66px;border-radius:50% 48% 52% 50% / 49% 52% 48% 51%;background:#fff;color:#B08478;display:flex;align-items:center;justify-content:center;border:3.5px solid #C3A199;box-shadow:inset 0 0 0 4px #fff,inset 0 0 0 5.5px #EBDDD4,0 5px 12px rgba(138,100,86,.10);transition:transform .15s ease;}
.sc-rail-c:hover .sc-rail-ring{transform:translateY(-2px) rotate(-2deg);}
.sc-rail-c.active .sc-rail-ring{background:#fff7f0;border-color:#8a5240;color:#8a5240;}
.sc-rail-label{font-size:13.5px;font-weight:600;text-align:center;line-height:1.2;}
@media (min-width:1100px){
  .sc-rail{display:flex;flex-direction:column;align-items:center;gap:14px;flex:0 0 112px;order:0;position:sticky;top:10px;align-self:flex-start;max-height:calc(100vh - 20px);overflow-y:auto;padding:6px 4px 16px;scrollbar-width:thin;}
}
/* --- מודעות צמודות לשוליים: התוכן הראשי מתרחב ונשאר ממורכז --- */
.container.sc-wide{max-width:none;padding:0 10px;}
.page-with-sidebars .main-col{max-width:1800px;margin-inline:auto;}
/* update168: מודעות חיצוניות - נקי, בלי מסגרת כבדה. מוסתרות במסכים צרים (שם העמודות הצדדיות קטנות) - שורת דף הבית כן מוצגת */
.sc-extad{position:relative;margin:0 0 14px;border-radius:12px;overflow:hidden;background:#fff;border:1px solid #f0e8e2;line-height:0;}
.sc-extad img,.sc-extad video{display:block;width:100%;height:auto;max-height:460px;object-fit:contain;}
.sc-extad-tag{position:absolute;top:4px;left:4px;font-size:10px;line-height:1.3;background:rgba(255,255,255,.85);color:#9a8b83;padding:0 6px;border-radius:6px;}
.sc-extad-home-wrap{max-width:none;margin:18px 0;padding:0;}
.sc-extad-home{margin:0 0 12px;}
.sc-extad-home img,.sc-extad-home video{max-height:340px;}
@media (max-width:960px){ .side-col .sc-extad-stack{display:none;} }
.sc-extad-mob{display:none;}
@media (max-width:960px){
  .sc-extad-mob{display:block;margin:6px 0 4px;}
  .sc-extad-m{margin:0;border-radius:10px;}
  .sc-extad-m img,.sc-extad-m video{width:100%;height:auto;aspect-ratio:4/1;max-height:none;object-fit:cover;object-position:center;}
  /* מודעות הצדדים (גבוהות וצרות) מוצגות בטלפון שלמות וקטנות, בלי חיתוך, במרכז רצועה עדינה */
  .sc-extad-fit .sc-extad-m{background:linear-gradient(90deg,#EFE3DA,#F8F1EB 50%,#EFE3DA);border:0;}
  .sc-extad-fit .sc-extad-m a{display:block;text-align:center;}
  .sc-extad-fit .sc-extad-m img,.sc-extad-fit .sc-extad-m video{width:auto;max-width:100%;height:72px;max-height:72px;aspect-ratio:auto;margin:0 auto;object-fit:contain;}
}
.sc-edge{display:none;}
.page-with-sidebars .sc-edge-right{order:0;}
.page-with-sidebars .sc-edge-left{order:4;}
@media (min-width:1200px){
  .sc-edge{display:block;flex:0 0 130px;width:130px;position:sticky;top:10px;align-self:flex-start;max-height:calc(100vh - 20px);overflow:hidden;}
  .sc-edge .sc-extad img,.sc-edge .sc-extad video{max-height:min(640px,calc(100vh - 40px));}
  .side-col .sc-extad-stack{display:none;}
}
@media (min-width:1200px){ .side-col:not(:has(.side-stack > *)){display:none;} }
@media (min-width:1200px) and (max-width:1599px){
  .page-with-sidebars{gap:12px;}
  .page-with-sidebars .side-col{width:172px;}
}
@media (min-width:1600px){ .sc-edge{flex-basis:170px;width:170px;} }
.nav-btn.sc-login-btn{background:#8A6D5A;border-color:#76594E;color:#fff;font-weight:800;padding:6px 14px;font-size:14px;}
.nav-btn.sc-login-btn:hover{background:#76594E;}
.sc-extad-ph{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;min-height:260px;border:2px dashed #C9B3A8;border-radius:12px;color:#9A8278;font-size:13px;text-align:center;line-height:1.5;padding:10px;}
.sc-extad-ph span{font-size:11px;opacity:.8;}
.sc-link-strong{color:#8B4A3A;font-weight:800;text-decoration:underline;text-underline-offset:3px;}
.sc-link-strong:hover{opacity:.8;}
/* --- מודעת דרייברים: שורה דקה, מופיעה רק כשיש תמונה --- */
/* מודעת הדרייברים: פס רחב על כל רוחב המסך בתחתית כל עמוד (מעל הפוטר) */
.sc-drv-ad{width:100%;margin:24px 0 0;padding:0;line-height:0;text-align:center;}
.sc-drv-ad a,.sc-drv-ad div{display:block;}
.sc-drv-ad img{display:block;width:100%;height:auto;max-height:170px;object-fit:cover;border-radius:0;}
.sc-drv-ph{display:block;padding:14px;text-align:center;line-height:1.5;border:2px dashed #C9B3A8;color:#9A8278;font-size:13px;margin:24px 10px 0;border-radius:10px;}
/* --- דף הבית --- */
.sc-h4-search{max-width:640px;margin:20px auto 0;}
.sc-h4-search .search-box.sc-s-bar{max-width:none;margin:0;}
.sc-s-compact .sc-s-pill{align-items:center;background:#fff;border:2px solid #D9BFB5;box-shadow:0 8px 22px rgba(138,100,86,.10);border-radius:999px;}
.sc-s-compact .sc-s-seg{display:grid;grid-template-columns:auto 1fr;column-gap:8px;align-items:center;padding:7px 18px 6px;}
.sc-s-compact .sc-s-lbl{grid-column:1/-1;grid-row:1;font-size:11.5px;font-weight:700;color:#A67D72;line-height:1.1;margin:0 0 1px;}
.sc-s-compact .sc-s-seg>.city-autocomplete,.sc-s-compact .sc-s-seg>input{grid-column:2;grid-row:2;}
.sc-s-compact .sc-s-ico{grid-column:1;grid-row:2;}
.sc-s-compact .sc-s-seg-q{border-radius:0;}
.sc-s-compact .sc-s-ico{color:#B08478;display:inline-flex;flex:0 0 auto;}
.sc-s-compact .sc-s-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;}
.sc-s-compact .sc-s-seg input[type=text]{height:38px;font-size:17px;}
.sc-s-compact .sc-s-gobtn-ico{width:50px;height:50px;border-radius:50%;padding:0;margin:5px;display:flex;align-items:center;justify-content:center;background:linear-gradient(#9B7266,#76594E);box-shadow:0 3px 0 #5A443B;}
.sc-s-compact .sc-s-pills{margin-top:10px;gap:6px;}
.sc-s-compact .sc-s-pills .sc-s-toggle span,.sc-s-compact .sc-s-pillbtn{height:30px;padding:0 11px;font-size:12.5px;}
.sc-home2 .sc-lead{border:0;background:transparent;box-shadow:none;margin:6px auto 0;padding:2px 8px;}
.sc-home2 .sc-lead details summary{font-size:13.5px;font-weight:600;color:#9A7E75;}
.sc-h4-quote{position:relative;max-width:520px;margin:22px auto 0;padding:8px 28px 8px;display:grid;}
.sc-h4-quote::before{font-family:Georgia,serif;font-size:40px;line-height:.6;color:#E8D9D2;position:absolute;pointer-events:none;}
.sc-h4-q p::after{content:"\\201C";font-family:Georgia,serif;font-size:34px;line-height:0;color:#E0CEC6;margin-inline-start:6px;vertical-align:-.3em;}
.sc-h4-quote::before{content:"\\201D";top:8px;right:0;}
.sc-h4-q{grid-area:1/1;opacity:0;visibility:hidden;transition:opacity .9s ease,visibility .9s;text-align:center;}
.sc-h4-q.on{opacity:1;visibility:visible;}
.sc-h4-q blockquote{margin:0;}
.sc-h4-q p{margin:0;font-family:"Amatic SC","Assistant","Heebo",sans-serif;font-size:26px;line-height:1.2;color:#76665F;font-weight:400;}
.sc-h4-q figcaption,.sc-h4-q>figcaption{display:flex;flex-direction:row;justify-content:space-between;align-items:center;gap:10px;margin-top:6px;font-style:normal;font-size:13px;color:#A8978F;}
.sc-h4-q figcaption a{color:#7A5A50;font-weight:800;font-size:12.5px;font-style:italic;text-decoration:underline;text-decoration-thickness:1.5px;text-underline-offset:4px;text-decoration-color:#C9A99F;}
.sc-h4-q figcaption a:hover{color:#5A3F37;text-decoration-color:#7A5A50;}
.sc-h4-heart{font-size:17px;line-height:1;}
.sc-h4-q .weekly-tip-like{position:static;margin:0;padding:0;min-height:0;font-size:13px;background:none;border:0;box-shadow:none;border-radius:0;}
@media (max-width:720px){
  .sc-h4-inner{padding:24px 10px 6px;}
  .sc-h4-brand .sc-bsd{right:10px;}
  .sc-h4-logo{height:58px;max-width:170px;}
  .sc-h4-logo.sc-h4-logo-def{height:auto;width:auto;max-height:62px;max-width:150px;}
  .sc-h4-nfbrand{font-size:21px;padding-top:6px;}
  .sc-h4-logobox{width:132px;height:46px;border-radius:10px;}
  .sc-h4-logobox .sc-h4-logo{width:240px;height:240px;}
  .sc-h4-actions{gap:6px;padding-top:0;}
  .sc-h4-fav{width:34px;height:34px;}
  .sc-h4-my{width:34px;height:34px;padding:0;justify-content:center;}
  .sc-h4-mylabel{display:none;}
  .sc-h4-pub{height:34px;padding:0 11px;font-size:13px;}
  .sc-h3-menu{width:36px;height:36px;}
  .sc-h4 .sc-mobile-menu:not([hidden]){right:10px;left:auto;width:calc(100vw - 20px);max-width:300px;}
  .sc-h4-search{margin-top:14px;}
  .sc-s-compact .sc-s-pill{border-radius:26px;flex-direction:column;align-items:stretch;}
  .sc-s-compact .sc-s-seg{border-left:0;padding:4px 14px;}
  .sc-s-compact .sc-s-seg-q{border-bottom:1px solid #eee;}
  .sc-s-compact .sc-s-gobtn-ico{width:calc(100% - 16px);height:44px;border-radius:999px;margin:4px 8px 8px;}
  .sc-h4-quote{padding:10px 20px 14px;margin-top:24px;}
  .sc-h4-q p{font-size:23px;}
}
@media (max-width:420px){
  .sc-h4-inner{padding:24px 8px 4px;}
  .sc-h4-logo{height:52px;max-width:150px;}
  .sc-h4-logo.sc-h4-logo-def{height:auto;width:auto;max-height:58px;max-width:142px;}
  .sc-h4-actions{gap:4px;}
  .sc-h4-fav,.sc-h4-my{width:31px;height:31px;}
  .sc-h4-pub{height:31px;padding:0 8px;font-size:12px;}
  .sc-h3-menu{width:33px;height:33px;}
}
@media (max-width:370px){
  .sc-h4-logo{height:46px;max-width:128px;}
  .sc-h4-logo.sc-h4-logo-def{height:auto;width:auto;max-height:52px;max-width:128px;}
  .sc-h4-pub span[aria-hidden]{display:none;}
}
.tabs{display:flex;gap:10px;margin-bottom:18px;}
.tab{padding:8px 18px;border-radius:20px;background:var(--white);font-size:14px;}
.tab.active{background:var(--rose);color:var(--white);}
.sc-modal-overlay{position:fixed;inset:0;background:rgba(93,94,86,.55);display:flex;align-items:center;justify-content:center;z-index:100;padding:20px;}
.sc-modal{background:var(--white);border-radius:18px;padding:34px 30px;max-width:460px;max-height:88vh;overflow-y:auto;text-align:center;box-shadow:0 10px 40px rgba(0,0,0,.25);position:relative;}
.sc-modal h2{font-size:26px;margin:0 0 14px;}
.sc-modal p{font-size:16px;color:var(--dark);line-height:1.7;margin:0;}
.sc-modal-close{position:absolute;top:12px;left:14px;background:none;border:none;font-size:22px;color:var(--gray);cursor:pointer;}
.sc-modal-btn{margin-top:20px;}
/* Admin-only periodic gratitude reminder toast (see scShowGratitudeToast in the client script
   below) - bottom corner, small, self-dismissing, never blocks the page underneath it. */
.sc-gratitude-toast{position:fixed;bottom:20px;left:20px;z-index:150;background:var(--white);border:1.5px solid var(--rose);border-radius:14px;padding:16px 18px;max-width:300px;box-shadow:0 6px 24px rgba(0,0,0,.18);font-size:14px;line-height:1.6;text-align:right;}
@media (max-width:600px){.sc-gratitude-toast{left:12px;right:12px;max-width:none;bottom:12px;}}
/* וידג'ט "שיחות תמיכה ממתינות" הצף - צד ימין למעלה, כדי לא להתנגש עם הכפתור הצף ללקוחה
   (bottom:right) או עם טוסט התודה/וידג'ט הנגישות (bottom:left) - ר' scSupportOpenWidget למטה. */
.sc-support-open-widget{position:fixed;top:78px;left:20px;z-index:140;background:var(--white);border:1.5px solid var(--rose);border-radius:14px;box-shadow:0 6px 24px rgba(0,0,0,.18);font-size:13.5px;max-width:280px;text-align:right;overflow:hidden;}
.sc-support-open-widget-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;background:#FBEAEA;cursor:pointer;font-weight:800;}
.sc-support-open-widget-body{max-height:320px;overflow-y:auto;padding:6px 10px 10px;}
.sc-support-open-item{border-top:1px solid #eee2d8;padding:8px 0;}
.sc-support-open-item:first-child{border-top:none;}
.sc-support-open-item a{display:block;font-weight:700;color:var(--rose-dark);}
.sc-support-open-item .muted{margin:2px 0 0;}
@media (max-width:600px){.sc-support-open-widget{left:8px;right:8px;max-width:none;top:auto;bottom:8px;}}
/* הרחבת אזורי מגע (tap targets) במובייל בלבד, בעקבות בדיקת נגישות מגע מפורשת 2026-09-14 -
   הגדלת שטח הלחיצה סביב כפתורים קטנים בלי לשנות את הגודל החזותי של האייקון/הטקסט עצמו
   (padding/מידות קופסה+היסט מיקום מקביל, לא font-size גדול יותר), כדי שיהיה קל יותר ללחוץ
   עליהם באצבע. ממוקם בסוף גיליון הסגנונות בכוונה - כדי לגבור (באותה specificity) על ההגדרות
   הבסיסיות של אותן מחלקות שמוגדרות מוקדם יותר בקובץ. */
@media (max-width:720px){
  .sc-modal-close{padding:9px;top:3px;left:5px;}
  .view-btn{width:38px;height:38px;}
  .weekly-tip-like{min-height:34px;padding:8px 12px;}
  .sc-pw-toggle{padding:9px;left:-3px;}
}

/* ===== סרגל עליון חדש (2026-11-01): שורה אחת, לוגו קטן + בס"ד, "עוד", תפריט תחתון בנייד ===== */
.sc-hdr{flex-wrap:nowrap !important;gap:0 8px !important;padding:6px 16px !important;align-items:center;}
.sc-brand{display:flex;align-items:center;gap:8px;flex-shrink:0;}
.sc-brand .brand-logo{height:30px;}
.sc-bsd{font-size:11px;font-weight:700;color:#9b948b;letter-spacing:0;}
.sc-main-nav{flex:1 1 auto !important;flex-wrap:nowrap !important;gap:2px !important;justify-content:center !important;}
.sc-hdr .nav-link{font-size:13.5px;padding:6px 9px;}
.sc-nav-side{flex-direction:row !important;gap:6px !important;margin-inline-start:0 !important;padding-inline-start:0 !important;align-items:center;}
.sc-account-links{display:inline-flex;align-items:center;gap:4px;}
.sc-cta-short,.sc-burger,.sc-mobile-menu,.sc-bottom-nav{display:none;}
.sc-more{position:relative;}
.sc-more>summary{list-style:none;cursor:pointer;}
.sc-more>summary::-webkit-details-marker{display:none;}
.site-header-sticky .site-header{position:relative;z-index:5;}
.deals-ticker-wrap{position:relative;z-index:1;}
.sc-more-menu{position:absolute;top:calc(100% + 6px);inset-inline-start:0;background:#fff;opacity:1;border:1px solid #e5ddd0;border-radius:12px;box-shadow:0 10px 26px rgba(0,0,0,.16);padding:6px;min-width:170px;z-index:30;display:flex;flex-direction:column;}
.sc-more-menu a{padding:8px 12px;border-radius:8px;font-weight:600;font-size:14px;white-space:nowrap;}
.sc-more-menu a:hover{background:var(--cream);}
@media (min-width:721px) and (max-width:1120px){
  .sc-hdr{flex-wrap:wrap !important;}
  .sc-main-nav{order:3;flex:1 1 100% !important;}
  .sc-nav-side{margin-inline-start:auto !important;}
}
@media (min-width:721px){.sc-fold>summary{display:none;}}
@media (max-width:720px){
  .sc-hdr{padding:5px 10px !important;gap:0 8px !important;}
  .sc-burger{display:inline-flex;align-items:center;justify-content:center;width:40px;height:36px;font-size:21px;line-height:1;background:var(--white);border:1px solid #e1d6c9;border-radius:9px;color:var(--dark);cursor:pointer;flex-shrink:0;}
  .sc-main-nav,.sc-account-links{display:none !important;}
  .sc-brand{margin-inline:auto;}
  .sc-brand .brand-logo{height:26px;}
  .sc-nav-side{width:auto !important;flex:0 0 auto;}
  .sc-cta-full{display:none;}
  .sc-cta-short{display:inline;}
  .sc-hdr .sc-cta{font-size:12.5px !important;padding:5px 9px !important;}
  .sc-mobile-menu:not([hidden]){display:flex;flex-direction:column;background:var(--white);border-top:1px solid #e5ddd0;padding:6px 14px 12px;max-height:calc(100vh - 150px);overflow:auto;}
  .sc-mobile-menu a,.sc-mobile-menu button{display:block;padding:8px 6px;font-size:14.5px;font-weight:700;color:var(--dark);border:0;border-bottom:1px solid #f0e8de;background:none;text-align:right;font-family:inherit;cursor:pointer;width:100%;}
  .sc-mobile-menu-account{display:flex;flex-wrap:wrap;gap:8px;padding:10px 0 4px;}
  .sc-mm-label{padding:10px 6px 2px;font-size:12.5px;font-weight:800;color:var(--rose-dark);letter-spacing:.3px;}
  .sc-mobile-menu-account a{width:auto;border:1px solid #e1d6c9;border-radius:9px;padding:7px 12px;font-size:14px;}
  .sc-bottom-nav{display:flex;position:fixed;bottom:0;left:0;right:0;z-index:650;background:var(--white);border-top:1px solid #e5ddd0;box-shadow:0 -3px 14px rgba(0,0,0,.1);padding:4px 4px calc(5px + env(safe-area-inset-bottom));justify-content:space-around;}
  .sc-bottom-nav a{flex:1;display:flex;flex-direction:column;align-items:center;font-size:11px;font-weight:800;color:var(--gray);line-height:1.25;padding:2px 0;}
  .sc-bottom-nav a span{font-size:19px;line-height:1.15;}
  .sc-bottom-nav a.active{color:var(--accent);}
  body{padding-bottom:60px;}
  .sc-a11y-toggle{display:none;}
  .sc-a11y-widget{bottom:72px;left:10px;}
  .sc-a11y-panel{bottom:0;}
  .sc-support-widget{bottom:72px;right:10px;}
  .sc-signature{display:none;}
  #scCookieBanner{padding:7px 10px;gap:8px;flex-wrap:nowrap;font-size:12px;text-align:right;}
  #scCookieBanner .sc-ck-long{display:none;}
  #scCookieBanner button{padding:5px 11px !important;font-size:12.5px;white-space:nowrap;}
  #scInstallBanner{padding:8px 12px;font-size:14px;gap:8px;border-top-width:3px;}
  #scInstallBanner .sc-install-emoji{font-size:20px;}
  #scInstallBanner button[data-sc-install]{font-size:14px;padding:6px 14px;}
}
@media (min-width:721px){#scCookieBanner .sc-ck-short{display:none;}}
.sc-support-widget .sc-support-widget-btn{padding:0;gap:0;width:46px;height:46px;justify-content:center;}
.sc-support-widget .sc-support-label{max-width:0;opacity:0;}
.sc-support-widget:hover .sc-support-widget-btn,.sc-support-widget:focus-within .sc-support-widget-btn{padding:10px 16px;gap:6px;width:auto;height:auto;}
.sc-support-widget:hover .sc-support-label,.sc-support-widget:focus-within .sc-support-label{max-width:200px;opacity:1;}


/* ===== כרטיסים: תמונה כקובץ, לב מועדפות, פעולות מהירות ===== */
.card{position:relative;}
.card-photo-img{overflow:hidden;padding:0;}
.card-photo-img img{width:100%;height:100%;object-fit:cover;display:block;}
.card-photo-logo.card-photo-img img{object-fit:contain;}
.card-fav{position:absolute;top:8px;right:8px;z-index:3;width:32px;height:32px;border-radius:50%;background:rgba(255,255,255,.92);display:flex;align-items:center;justify-content:center;font-size:17px;line-height:1;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.2);user-select:none;}
.card-fav:hover{background:#fff;transform:scale(1.08);}
.card-quick{display:flex;gap:6px;justify-content:center;margin:6px 0 2px;}
.cq-btn{display:inline-flex;align-items:center;gap:4px;padding:4px 11px;border-radius:999px;font-size:12.5px;font-weight:800;cursor:pointer;border:1px solid #e1d6c9;background:#fff;color:var(--dark);}
.cq-btn svg{width:15px;height:15px;}
.cq-wa{border-color:#bfe8cf;background:#f1fbf5;color:#1c7a47;}
.cq-btn:hover{filter:brightness(.96);}
#scCardsGrid[data-view="compact"] .cq-btn span:last-child{display:none;}
#scCardsGrid[data-view="compact"] .cq-btn{padding:4px 9px;}
#scCardsGrid[data-view="compact"] .card-fav{width:26px;height:26px;font-size:14px;top:5px;right:5px;}
.sc-cm-overlay{position:fixed;inset:0;background:rgba(30,24,20,.55);backdrop-filter:blur(3px);-webkit-backdrop-filter:blur(3px);z-index:800;display:none;align-items:center;justify-content:center;padding:18px;}
.sc-cm-overlay.open{display:flex;}
.sc-cm-box{position:relative;background:var(--white);border-radius:22px;box-shadow:0 18px 60px rgba(0,0,0,.35);width:min(860px,100%);height:min(88vh,900px);overflow:hidden;}
.sc-cm-box iframe{width:100%;height:100%;border:0;display:block;background:var(--white);}
.sc-cm-close{position:absolute;top:14px;left:14px;z-index:3;width:42px;height:42px;border-radius:50%;border:0;background:rgba(255,255,255,.95);box-shadow:0 2px 10px rgba(0,0,0,.2);font-size:17px;font-weight:800;cursor:pointer;color:var(--dark);}
.sc-cm-full{position:absolute;top:20px;right:16px;z-index:3;background:rgba(255,255,255,.95);box-shadow:0 2px 10px rgba(0,0,0,.2);border-radius:999px;padding:5px 14px;font-size:13px;font-weight:800;color:var(--dark);}
.sc-cm-loading{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-weight:800;color:var(--rose-dark);z-index:1;}
@media (max-width:720px){.sc-cm-overlay{padding:8px;}.sc-cm-box{height:94vh;border-radius:18px;}}
.sc-toast{position:fixed;left:50%;bottom:90px;transform:translateX(-50%);background:var(--dark);color:#fff;padding:9px 16px;border-radius:999px;font-size:13.5px;font-weight:700;z-index:900;box-shadow:0 6px 18px rgba(0,0,0,.25);max-width:90vw;text-align:center;}

.sc-s-sort{font-family:inherit;font-size:13px;padding:4px 8px;border:1px solid #e1d6c9;border-radius:999px;background:var(--white);color:var(--dark);font-weight:700;max-width:160px;}

/* ===== הרשמת עצמאית קלילה: טקסט שיווקי ופרטים נוספים מקופלים ===== */
.sc-join-fold,.sc-join-more{margin-top:10px;text-align:right;}
.sc-join-fold>summary,.sc-join-more>summary{cursor:pointer;list-style:none;font-weight:800;font-size:14.5px;color:var(--accent);padding:9px 14px;border:1px dashed #cdbfae;border-radius:12px;background:var(--white);text-align:center;}
.sc-join-fold>summary::-webkit-details-marker,.sc-join-more>summary::-webkit-details-marker{display:none;}
.sc-join-fold[open]>summary,.sc-join-more[open]>summary{margin-bottom:12px;}
/* (update160) הרשמה פשוטה ונוחה בטלפון: תיבות סימון גדולות, שורה שלמה ללחיצה, כפתור שליחה גדול */
.sc-chk{display:flex;align-items:center;gap:12px;font-weight:600;font-size:15.5px;line-height:1.45;margin:8px 0 0;padding:11px 12px;border:1.5px solid #e5d9c6;border-radius:12px;background:var(--white);cursor:pointer;-webkit-tap-highlight-color:transparent;}
.sc-chk input[type=checkbox]{width:28px;height:28px;min-width:28px;flex:none;margin:0;accent-color:var(--rose-dark);cursor:pointer;}
.sc-chk:has(input:checked){border-color:var(--rose-dark);background:#fff4f1;}
.sc-chk-consent{align-items:flex-start;margin-top:18px;padding:14px;background:var(--cream);border:2px solid var(--rose-dark);font-weight:700;}
.sc-chk-consent input[type=checkbox]{width:32px;height:32px;min-width:32px;margin-top:2px;}
.sc-join-submit{min-height:54px;font-size:19px !important;font-weight:800;background:var(--accent) !important;border-color:var(--accent) !important;color:#fff !important;}
.sc-autosave-note{margin:0 0 6px;font-size:13px;color:var(--gray);text-align:center;line-height:1.5;}
.referral-source-choice label input[type=radio]{width:22px;height:22px;vertical-align:middle;margin-inline-end:6px;accent-color:var(--rose-dark);}
.sc-join-more>summary{min-height:44px;display:flex;align-items:center;justify-content:center;}
@media (max-width:720px){
  #scWelcomeModal{display:none !important;}
  #scJoinForm{padding:16px 14px;}
  #scJoinForm label{margin-top:12px;}
  #scJoinForm input[type=text],#scJoinForm input[type=email],#scJoinForm input[type=password],#scJoinForm input[type=tel],#scJoinForm select{font-size:16px;min-height:46px;}
}
.sc-s-viewwrap{margin:10px 0 2px;}
.sc-s-viewwrap .sc-s-view{margin:0 auto;padding:8px 10px;background:var(--cream);border-radius:14px;}
.sc-s-viewwrap .sc-s-view .view-btn{min-height:36px;padding:6px 9px;font-size:13px;}
.sc-s-viewwrap .sc-s-view{padding:8px 6px;}
.sc-s-viewwrap .sc-s-view{gap:5px;width:100%;box-sizing:border-box;}
.sc-s-viewwrap .sc-s-sort{max-width:150px;}
@media (max-width:720px){
  #scCardsGrid[data-view="compact"]{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;}
  #scCardsGrid[data-view="compact"] .card-photo{height:120px;}
  #scCardsGrid[data-view="compact"] .card-body{padding:8px 9px;gap:2px;}
  #scCardsGrid[data-view="compact"] .card-name{font-size:14.5px;line-height:1.25;}
  #scCardsGrid[data-view="compact"] .card-field{display:block;font-size:12px;font-weight:700;color:var(--gray);margin:0;}
}
@media (max-width:400px){
  #scJoinForm{padding:14px 10px;}
  .sc-chk{gap:10px;padding:10px;font-size:14.5px;}
  .sc-chk-consent{padding:12px 10px;font-size:14px;line-height:1.5;}
  .sc-chk input[type=checkbox]{width:26px;height:26px;min-width:26px;}
  .sc-chk-consent input[type=checkbox]{width:30px;height:30px;min-width:30px;}
}
.sc-modal-overlay{z-index:800 !important;}


/* ===== כרטיסיית עצמאית ממוקדת (2026-11-01) ===== */
.pf-wrap .profile-detail{max-width:720px;}
.pf-hero{text-align:right;padding:0 24px 22px;}
.pf-cover{height:84px;margin:0 -24px;border-radius:16px 16px 0 0;background-size:cover;background-position:center;background-color:#e9ddd0;}
.pf-cover-plain{height:64px;background:linear-gradient(135deg,#e6d6c4,#f3e9dd 60%,#ead9c6);}
.pf-top{display:flex;gap:16px;align-items:flex-start;}
.pf-top .pf-id{padding-top:10px;}
.pf-logo-box{position:relative;z-index:3;width:150px;height:120px;margin-top:-52px;background:#fff;border:3px solid #fff;border-radius:16px;display:flex;align-items:center;justify-content:center;padding:4px;overflow:hidden;flex-shrink:0;cursor:zoom-in;box-shadow:0 3px 12px rgba(80,60,40,.25);transform-origin:top right;transition:transform .28s ease,box-shadow .28s ease;}
@media (hover:hover) and (min-width:721px){.pf-logo-box:hover{transform:scale(1.7);z-index:30;box-shadow:0 12px 34px rgba(80,60,40,.38);}}
.pf-logo-box img{max-width:100%;max-height:100%;width:auto;height:auto;object-fit:contain;display:block;}
.pf-logo-initials{background:linear-gradient(135deg,var(--rose),var(--cream));color:var(--white);font-size:34px;font-weight:700;cursor:default;}
.pf-id{min-width:0;flex:1;}
.pf-name{margin:0;font-size:25px;line-height:1.25;color:#5c5d55;overflow-wrap:anywhere;}
.pf-cat{margin-top:4px;font-size:14px;font-weight:700;color:var(--accent);}
.pf-stats{display:flex;flex-wrap:wrap;gap:6px 16px;margin-top:8px;font-size:13.5px;font-weight:700;color:var(--gray);align-items:center;}
.pf-rating .stars{color:#D9A441;font-size:16px;letter-spacing:1px;}
.pf-badges{margin-top:12px;display:flex;gap:6px;flex-wrap:wrap;}
.pf-actions{display:flex;gap:10px;margin-top:16px;flex-wrap:wrap;}
.pf-btn{flex:1 1 90px;display:inline-flex;align-items:center;justify-content:center;gap:7px;text-align:center;border-radius:12px;padding:12px 10px;font-weight:800;font-size:15px;border:1.5px solid #cdbfae;background:#fff;color:var(--dark);cursor:pointer;font-family:inherit;line-height:1.2;}
.pf-btn:hover{filter:brightness(.97);}
.pf-btn svg{width:20px;height:20px;fill:#fff;}
.pf-wa{background:#25D366;border-color:#25D366;color:#fff;flex:2 1 220px;font-size:16px;}
.pf-wa svg{fill:#fff;}
.pf-wa svg path{fill:#fff;}
.pf-primary{background:var(--accent);border-color:var(--accent);color:#fff;flex:2 1 200px;}
.pf-fav{flex:0 0 52px;font-size:20px;padding:10px 0;}
.pf-deal{margin-top:14px;}
.pf-deal .deal-box{display:block;max-width:100%;margin-top:0;background:#fff4e8;border:1.5px dashed #d9a98e;border-radius:12px;padding:12px 16px;font-size:15px;font-weight:700;text-align:center;}
.pf-deal .deal-box>div>span:last-child{flex:0 1 auto !important;text-align:center;}
.pf-deal .deal-box .btn{display:inline-block;margin-inline:auto;}
.pf-links{display:flex;gap:8px;flex-wrap:wrap;margin-top:14px;}
.pf-link{border:1px solid #d9cfc3;background:#fff;border-radius:999px;padding:6px 14px;font-size:13px;font-weight:700;color:var(--dark);}
.pf-about h3,.pf-wrap .profile-detail>h3{margin:0 0 8px;font-size:18px;text-align:right;}
.pf-desc{font-size:15px;line-height:1.8;margin:0;white-space:pre-line;}
.pf-desc.pf-clamp{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;}
.pf-more{margin-top:6px;background:none;border:0;color:var(--accent);font-weight:800;font-size:13.5px;cursor:pointer;font-family:inherit;padding:0;}
.pf-rev-summary{display:flex;align-items:baseline;gap:10px;margin:0 0 12px;font-weight:700;color:var(--gray);}
.pf-rev-num{font-size:30px;font-weight:800;color:#D9A441;}
.pf-sticky{display:none;}
@media (max-width:720px){
  .pf-hero{padding:16px 14px;}
  .pf-hero{padding:0 14px 16px;}
  .pf-cover{height:64px;margin:0 -14px;}
  .pf-cover-plain{height:52px;}
  .pf-logo-box{width:112px;height:90px;margin-top:-40px;border-radius:13px;padding:3px;}
  .pf-name{font-size:19px;}
  /* מובייל: לוגו ושם העסק והפרטים ממורכזים בעמוד (לא נדחסים בצד הלוגו, במיוחד כשהעמודות הצדדיות מצמצמות את הכרטיס) */
  .pf-top{flex-direction:column;align-items:center;gap:4px;text-align:center;}
  .pf-top .pf-id{padding-top:4px;width:100%;text-align:center;}
  .pf-stats,.pf-badges,.pf-links{justify-content:center;}
  .pf-stats{gap:6px 14px;}
  .pf-links .pf-link{max-width:100%;overflow-wrap:anywhere;}
  .pf-actions{display:none;}
  .pf-sticky{display:flex;position:fixed;bottom:0;left:0;right:0;z-index:650;background:#fff;border-top:1px solid #e5ddd0;box-shadow:0 -3px 14px rgba(0,0,0,.12);padding:8px 10px calc(8px + env(safe-area-inset-bottom));gap:8px;}
  .pf-sticky .pf-btn{padding:10px 6px;font-size:14px;}
  .pf-sticky .pf-wa{flex:2 1 120px;}
}


/* ===== מירוץ הלקוחות (הסתיים) בעיצוב תואם לאתר + רשת התחומים בדף הבית ===== */
.race-ended{max-width:680px;margin:12px auto;background:linear-gradient(180deg,#fffaf3,#f8efe4);border:1px solid #e6d3bd;border-radius:18px;padding:18px 20px;box-shadow:0 6px 20px rgba(154,142,129,.2);position:relative;overflow:hidden;}
.race-ended::before{content:"";position:absolute;inset-inline-start:0;top:0;bottom:0;width:5px;background:linear-gradient(180deg,#d9a441,#b9854a);}
.race-ended-head{display:flex;align-items:center;gap:14px;margin-bottom:12px;}
.race-ended-flag{width:50px;height:50px;border-radius:50%;background:#fff;border:2px solid #e6d3bd;display:flex;align-items:center;justify-content:center;font-size:26px;flex-shrink:0;box-shadow:0 2px 8px rgba(0,0,0,.08);}
.race-ended-title{font-size:20px;font-weight:800;color:#6b4b36;line-height:1.3;}
.race-ended-sub{font-size:14px;font-weight:600;color:var(--gray);margin-top:2px;}
.race-ended-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px;}
.race-ended-item{display:flex;align-items:center;gap:12px;background:#fff;border:1px solid #efe3d3;border-radius:12px;padding:9px 12px;}
.race-ended-medal{font-size:24px;width:34px;text-align:center;flex-shrink:0;}
.race-ended-prize{display:flex;flex-direction:column;min-width:0;}
.race-ended-prize strong{font-size:15px;color:var(--dark);line-height:1.35;}
.race-ended-sponsor{font-size:12.5px;font-weight:600;color:var(--gray);margin-top:1px;}
.race-ended-sponsor a{color:var(--accent);font-weight:800;text-decoration:underline;text-underline-offset:2px;}
@media (min-width:721px){.home-cats{display:none;}}
@media (max-width:720px){
  .home-cats .section-title{font-size:20px;margin:22px 0 10px;}
  .home-cats .cat-grid{grid-template-columns:repeat(3,1fr);gap:8px;}
  .home-cats .cat-card{padding:10px 4px;font-size:12px;line-height:1.3;border-radius:12px;}
  .home-cats .cat-icon{display:block;font-size:22px;margin-bottom:2px;}
  .race-ended{padding:14px 14px;}
  .race-ended-title{font-size:17px;}
}

`;

function subcatsJsMap() {
  const d = db.load();
  const map = {};
  d.categories.forEach((c) => { map[c.id] = (c.subcategories || []).map((s) => ({ id: s.id, name: s.name })); });
  return map;
}

// A searchable city text field instead of a giant <select> (100+ cities) - drop-in
// replacement wherever a city dropdown was used. `fieldName` is the name of the hidden
// input actually submitted with the form ("cityId" on POST forms, "city" on the GET search
// filters), `selectedId`/`selectedName` pre-fill it when editing something that already has
// a city, and `placeholder` is the text shown in the empty field.
function cityAutocompleteHtml({ fieldName, selectedId, selectedName, placeholder, ariaLabel, textName }) {
  return `<div class="city-autocomplete">
    <input type="text" class="city-autocomplete-input"${textName ? ` name="${esc(textName)}"` : ""} placeholder="${esc(placeholder || "הקלידי שם עיר...")}"${ariaLabel ? ` aria-label="${esc(ariaLabel)}"` : ""} autocomplete="off" value="${esc(selectedName || "")}" data-orig-id="${esc(selectedId || "")}" data-orig-name="${esc(selectedName || "")}" />
    <input type="hidden" name="${esc(fieldName)}" class="city-autocomplete-hidden" value="${esc(selectedId || "")}" />
    <div class="city-autocomplete-list" hidden></div>
  </div>`;
}

// ניתוב מיקום (breadcrumb) - לפי בקשה מפורשת: "דף הבית >> יופי וטיפוח >> ..." עם אפשרות
// ללחוץ על כל שלב כדי לחזור אליו. `items` הוא מערך {label, href} - href מוגדר = לינק פעיל,
// href חסר/null = השלב הנוכחי (העמוד שבו היא כרגע, לא לינק, מודגש). דף הבית תמיד ראשון
// ומתווסף אוטומטית - קוראות ל-breadcrumbHtml רק עם השלבים שאחריו (קטגוריה/תת-קטגוריה/
// עצמאית וכו'). נבנה כ-<nav> נגיש עם aria-label, לא כחלק מ-page() כי לא כל עמוד צריך אותו.
function breadcrumbHtml(items) {
  const all = [{ label: "דף הבית", href: "/" }, ...(items || []).filter((it) => it && it.label)];
  const partsHtml = all.map((it, i) => {
    const isLast = i === all.length - 1;
    const crumb = (it.href && !isLast) ? `<a href="${esc(it.href)}">${esc(it.label)}</a>` : `<span class="breadcrumb-current">${esc(it.label)}</span>`;
    return i === 0 ? crumb : `<span class="breadcrumb-sep" aria-hidden="true">›</span>${crumb}`;
  }).join("");
  return `<nav class="breadcrumb" aria-label="נתיב ניווט">${partsHtml}</nav>`;
}

function sidebarCatName(d, id) {
  const c = d.categories.find((x) => x.id === id);
  return c ? c.name : "-";
}

// The small round thumbnail shown to the right of the text on a sponsor/ad sidebar card (see
// the .side-ad-photo CSS above) - the business's own photo/logo if it has one, otherwise the
// sitewide default business logo, otherwise no image at all (text-only, same as before this
// feature existed). photoUri/logoUri come from whichever record (freelancer or listing) is
// actually being advertised - a listing only ever has its own logoDataUri, never a photo.
function sideAdPhotoHtml(photoUri, logoUri, d, name) {
  if (mode.logosOnly()) photoUri = null;
  const uri = photoUri || logoUri || (d.settings && d.settings.defaultBusinessLogoDataUri) || null;
  if (uri) return `<div class="side-ad-photo" style="background-image:url('${esc(imgSrc(uri) || uri)}');"></div>`;
  const initial = String(name || "").trim().charAt(0);
  return initial ? `<div class="side-ad-photo-initial">${esc(initial)}</div>` : "";
}

function sponsorCardHtml(f, d) {
  return `
    <a class="side-ad-card" href="/freelancer/${f.id}" style="display:block;">
      <div class="side-ad-card-row">
        ${sideAdPhotoHtml(f.photoDataUri, f.logoDataUri, d, f.businessName || f.name)}<span class="side-mini-mark">👑</span>
        <div class="side-ad-card-text">
          <span class="badge badge-leading">👑 נותנת חסות</span>
          <h4>${esc(f.businessName || f.name)}</h4>
          <div class="muted">${esc(sidebarCatName(d, f.categoryId))}</div>
        </div>
      </div>
    </a>`;
}

// listing (optional) - a freelancer can choose to advertise one specific additional
// listing rather than her whole main profile, so the ad card and its link need to point at
// whichever one is actually the paid ad.
function adCardHtml(f, d, listing) {
  const target = listing || f;
  const href = listing ? `/freelancer/${f.id}/listing/${listing.id}` : `/freelancer/${f.id}`;
  const categoryId = listing ? listing.categoryId : f.categoryId;
  return `
    <a class="side-ad-card side-ad-card-pinned" href="${href}" style="display:block;">
      <div class="side-ad-card-row">
        ${sideAdPhotoHtml(listing ? null : f.photoDataUri, target.logoDataUri, d, target.businessName || target.name)}<span class="side-mini-mark">📣</span>
        <div class="side-ad-card-text">
          <span class="badge badge-ad">${!listing && f.adSource === "race" ? "📣 עסק מוביל" : "📣 מודעה"}</span>
          <h4>${esc(target.businessName || target.name)}</h4>
          <div class="muted">${esc(sidebarCatName(d, categoryId))}</div>
        </div>
      </div>
    </a>`;
}

// Sponsors and ads share the same six sidebar slots (three per side) on every page of the
// site, regardless of login state. Sponsors always take priority - they fill the shared
// slots first - and ads only fill whatever slots are left over. That way, the moment Sapir
// removes a sponsor, an ad automatically becomes eligible to take the freed slot, with no
// separate toggle needed. Both columns are always rendered (even empty) so their fixed width
// is always reserved on both sides - otherwise, whenever the two sides had an uneven number
// of cards (or none at all on one side), the empty side would take up no space and the whole
// main column would visibly drift toward the fuller side instead of staying centered.
// "האם המודעה שלה מוצגת בפועל כרגע" - מקבילה ל-isFreelancerCurrentlyAdvertised ב-server.js
// (נוסף 2026-09-09 יחד עם פרס "פרסום חינם" במרוץ ההפניות - ר' ההערה המלאה שם), משוכפלת כאן
// כי sidebarColumnsHtml למטה (הפאנל הצדדי "עסקים ממומנים", מוזרק לכל עמוד באתר) חי ב-layout.js
// ואין לו גישה ישירה לפונקציית התאריך של אזור הזמן הישראלי שבצד server.js. משתמשת בתאריך UTC
// פשוט (במקום ישראל-מקומי במדויק) - הפרש של כמה שעות סביב חצות לא משנה כלום עבור "עד איזה יום"
// מודעה בחינם, כך שאין צורך לייבא/לשכפל את כל לוגיקת אזור הזמן המדויקת בשביל זה.
function isCurrentlyAdvertisedForSidebar(f) {
  if (!f.isAdvertised) return false;
  if (!f.isAdvertisedUntil) return true;
  return new Date().toISOString().slice(0, 10) <= f.isAdvertisedUntil;
}
// ---- עסקים מומלצים (2026-11-01): במקום העמודות בצדדים - שורה אופקית מעל התוצאות (בית + חיפוש) ----
function featuredItems(d) {
  const NF = mode.isNetfree();
  const items = [];
  if (NF) {
    const ok = (f) => mode.freelancerVisible(f);
    d.freelancers.filter((f) => ok(f) && f.netfreeSponsor).forEach((f) => items.push({ f, listing: null, kind: "sponsor" }));
    d.freelancers.filter((f) => ok(f) && f.netfreeAd && !f.netfreeSponsor).forEach((f) => items.push({ f, listing: null, kind: "ad" }));
    return items;
  }
  const eligible = (f) => f.status === "approved" && f.active !== false;
  d.freelancers.filter((f) => eligible(f) && f.isLeadingBusiness).forEach((f) => items.push({ f, listing: null, kind: "sponsor" }));
  d.freelancers.filter((f) => eligible(f) && isCurrentlyAdvertisedForSidebar(f) && !f.isLeadingBusiness).forEach((f) => items.push({ f, listing: null, kind: "ad" }));
  d.freelancers.forEach((f) => {
    if (!eligible(f)) return;
    (f.additionalListings || []).forEach((l) => { if (l.status === "approved" && l.isAdvertised) items.push({ f, listing: l, kind: "ad" }); });
  });
  return items;
}
function shuffleCopy(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function featuredCardHtml(it, d) {
  const f = it.f, l = it.listing, target = l || f;
  const href = l ? `/freelancer/${f.id}/listing/${l.id}` : `/freelancer/${f.id}`;
  const name = target.businessName || target.name || "";
  const cat = d.categories.find((c) => c.id === (l ? l.categoryId : f.categoryId));
  const city = d.cities.find((c) => c.id === (l ? l.cityId : f.cityId));
  let photo = mode.logosOnly() ? null : (l ? null : f.photoDataUri);
  const logo = target.logoDataUri || (d.settings && d.settings.defaultBusinessLogoDataUri) || null;
  const uri = photo || logo;
  const imgStyle = uri ? `background-image:url('${esc(imgSrc(uri) || uri)}');background-size:${photo ? "cover" : "contain"};` : "";
  const hasDeal = !!((target.dealText || "").trim() && !target.bannerHidden);
  return `<a class="sc-feat-card" href="${href}">
      <span class="sc-feat-tag">${it.kind === "sponsor" ? "👑 נותנת חסות" : "מומלץ"}</span>
      ${hasDeal ? `<span class="sc-feat-tag sc-feat-deal">🎁 הטבה</span>` : ""}
      <div class="sc-feat-img" style="${imgStyle}">${uri ? "" : esc(String(name).trim().charAt(0))}</div>
      <b>${esc(name)}</b>
      <small>${esc([cat ? cat.name : "", city ? city.name : ""].filter(Boolean).join(" · "))}</small>
    </a>`;
}
function featuredStripHtml(d, opts) {
  opts = opts || {};
  let items = featuredItems(d);
  if (opts.categoryId) items = items.filter((it) => (it.listing ? it.listing.categoryId : it.f.categoryId) === opts.categoryId);
  if (!items.length) return "";
  const sponsors = shuffleCopy(items.filter((it) => it.kind === "sponsor"));
  const ads = shuffleCopy(items.filter((it) => it.kind !== "sponsor"));
  const shown = [...sponsors, ...ads].slice(0, 12);
  return `<section class="sc-feat" aria-label="עסקים מומלצים">
    <h2 class="sc-feat-title">⭐ עסקים מומלצים</h2>
    <div class="sc-feat-row">${shown.map((it) => featuredCardHtml(it, d)).join("")}</div>
  </section>`;
}

// ---- סרגל תחומים עם תפריט תתי-תחומים (2026-11-01). בדסקטופ בלבד (במובייל יש כפתורי תחומים בחיפוש) ----
function catBarHtml(d) {
  if (!d.categories.length) return "";
  const feat = mode.isNetfree() ? [] : featuredItems(d);
  const VISIBLE = 5;
  const visibleCats = d.categories.slice(0, VISIBLE), moreCats = d.categories.slice(VISIBLE);
  const btn = (c) => `<button type="button" class="cat-btn" data-cat="${esc(c.id)}" aria-expanded="false" aria-controls="catMega-${esc(c.id)}" title="${esc(c.name)}">${esc(c.name)}<span class="cat-caret" aria-hidden="true">▾</span></button>`;
  const buttons = visibleCats.map(btn).join("") + (moreCats.length ? `<button type="button" class="cat-btn" data-cat="more" aria-expanded="false" aria-controls="catMega-more">עוד תחומים<span class="cat-caret" aria-hidden="true">▾</span></button>` : "");
  const morePanel = moreCats.length ? `<div class="cat-mega" id="catMega-more" role="region" aria-label="עוד תחומים" hidden><div class="container cat-mega-inner">${[0, 1, 2].map((i) => { const per = Math.ceil(moreCats.length / 3); const part = moreCats.slice(i * per, (i + 1) * per); return part.length ? `<div class="cat-col">${part.map((c) => `<a href="/search?category=${encodeURIComponent(c.id)}">${esc(c.name)}</a>`).join("")}</div>` : ""; }).join("")}</div></div>` : "";
  const panels = visibleCats.map((c) => {
    const subs = c.subcategories || [];
    const per = Math.max(1, Math.ceil(subs.length / 3));
    const cols = [0, 1, 2].map((i) => subs.slice(i * per, (i + 1) * per)).filter((a) => a.length);
    const colHtml = cols.map((a) => `<div class="cat-col">${a.map((s) => `<a href="/search?category=${encodeURIComponent(c.id)}&amp;subcategory=${encodeURIComponent(s.id)}">${esc(s.name)}</a>`).join("")}</div>`).join("");
    const quick = `<div class="cat-col cat-col-quick"><h4>בכל התחום</h4>
        <a href="/search?category=${encodeURIComponent(c.id)}&amp;withDeal=1">🎁 עסקים עם הטבה</a>
        <a href="/search?category=${encodeURIComponent(c.id)}&amp;homeVisit=1">🚗 מגיעות עד הבית</a>
        <a class="cat-all" href="/search?category=${encodeURIComponent(c.id)}">לכל העסקים בתחום ›</a></div>`;
    const it = shuffleCopy(feat.filter((x) => (x.listing ? x.listing.categoryId : x.f.categoryId) === c.id))[0];
    const featHtml = it ? `<div class="cat-feat">${featuredCardHtml(it, d)}</div>` : "";
    return `<div class="cat-mega" id="catMega-${esc(c.id)}" role="region" aria-label="${esc(c.name)}" hidden><div class="container cat-mega-inner">${colHtml}${quick}${featHtml}</div></div>`;
  }).join("");
  return `<nav class="cat-bar" aria-label="תחומים"><div class="container cat-bar-inner">${buttons}</div>${panels}${morePanel}</nav>
  <script>
  (function(){
    var bar=document.querySelector(".cat-bar"); if(!bar) return;
    var btns=[].slice.call(bar.querySelectorAll(".cat-btn")), open=null, timer=null;
    function closeAll(){ btns.forEach(function(b){b.setAttribute("aria-expanded","false");b.classList.remove("on");}); [].forEach.call(bar.querySelectorAll(".cat-mega"),function(m){m.hidden=true;}); open=null; }
    function show(b){ closeAll(); var m=document.getElementById("catMega-"+b.getAttribute("data-cat")); if(!m) return; m.hidden=false; b.setAttribute("aria-expanded","true"); b.classList.add("on"); open=b; }
    btns.forEach(function(b){
      b.addEventListener("click",function(){ if(open===b) closeAll(); else show(b); });
      b.addEventListener("mouseenter",function(){ if(window.matchMedia("(hover:hover)").matches){ clearTimeout(timer); timer=setTimeout(function(){show(b);},120); } });
    });
    bar.addEventListener("mouseleave",function(){ clearTimeout(timer); if(window.matchMedia("(hover:hover)").matches) timer=setTimeout(closeAll,250); });
    bar.addEventListener("mouseenter",function(){ clearTimeout(timer); });
    document.addEventListener("click",function(e){ if(!bar.contains(e.target)) closeAll(); });
    document.addEventListener("keydown",function(e){ if(e.key==="Escape") closeAll(); });
  })();
  </script>`;
}

// ---- update168: מודעות חיצוניות (תמונות שהמנהלת מעלה - לא גוגל), בצד ימין / שמאל / שורת דף הבית ----
// d.settings.extAds = [{ id, img, link, slot: "right"|"left"|"home", pages: "*" | ["home","search",...], active, order, netfree, alt }]
const EXT_AD_PAGES = [
  ["home", "דף הבית"], ["search", "חיפוש"], ["deals", "הטבות"], ["jobs", "דרושות"], ["stories", "סיפורי השראה"],
  ["community", "קהילה"], ["arena", "הזירה"], ["business", "עמודי עסקים"], ["about", "מי אנחנו / אודות"], ["other", "שאר העמודים"],
];
function extAdPageKey(p) {
  p = String(p || "/");
  if (p === "/" || p === "") return "home";
  if (/^\/search/.test(p)) return "search";
  if (/^\/deals/.test(p)) return "deals";
  if (/^\/jobs/.test(p)) return "jobs";
  if (/^\/stories/.test(p)) return "stories";
  if (/^\/community/.test(p)) return "community";
  if (/^\/arena/.test(p)) return "arena";
  if (/^\/freelancer\//.test(p)) return "business";
  if (/^\/(about|support)/.test(p)) return "about";
  return "other";
}
function extAdsFor(d, slot) {
  const list = (d.settings && Array.isArray(d.settings.extAds)) ? d.settings.extAds : [];
  const key = extAdPageKey(mode.currentPath());
  const nf = mode.isNetfree();
  const pick = (match) => list
    .filter((a) => a && a.img && a.active !== false && match(a.slot) && (!nf || a.netfree === true) && (a.pages === "*" || (Array.isArray(a.pages) && a.pages.includes(key))))
    .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
  if (slot === "right" || slot === "left") {
    // שני הצדדים תמיד מלאים: מודעה שמוגדרת "בשני הצדדים" מופיעה בשניהם; ואם לצד אחד אין מודעה - מוצגות שם מודעות הצד השני.
    const mine = pick((sl) => sl === slot || sl === "both");
    if (mine.length) return mine;
    return pick((sl) => sl === "right" || sl === "left" || sl === "both");
  }
  return pick((sl) => sl === slot);
}
function extAdHtml(a, cls) {
  const src = imgSrc(a.img);
  if (!src) return "";
  const media = a.type === "video"
    ? `<video src="${esc(src)}" muted loop playsinline preload="metadata" ${a.alt ? `aria-label="${esc(a.alt)}"` : ""}></video>`
    : `<img src="${esc(src)}" alt="${esc(a.alt || "מודעה")}" loading="lazy" onerror="var e=this.closest('.sc-extad');if(e)e.style.display='none';" />`;
  const tel = /^[0-9+*#]{3,20}$/.test(a.phone || "") ? a.phone : "";
  const inner = tel ? `<a href="tel:${esc(tel)}" aria-label="חיוג מהיר">${media}</a>` : (a.link ? `<a href="${esc(a.link)}" target="_blank" rel="noopener sponsored">${media}</a>` : media);
  return `<div class="sc-extad ${cls}">${inner}<span class="sc-extad-tag">מודעה</span></div>`;
}
// כמה מודעות באותו מקום - מוצגת אחת בכל פעם ומתחלפת כל כמה שניות (וידאו מתנגן בלי קול, בלופ, רק כשהוא מוצג).
const EXT_AD_ROTATE_JS = `<script>(function(){var s=document.currentScript,c=s&&s.previousElementSibling;if(!c)return;var it=[].slice.call(c.querySelectorAll(".sc-extad"));function play(el,on){var v=el.querySelector("video");if(!v)return;try{if(on){v.currentTime=0;var p=v.play();if(p&&p.catch)p.catch(function(){});}else v.pause();}catch(e){}}if(it.length<2){if(it[0])play(it[0],true);return;}var i=0;it.forEach(function(e,k){e.style.display=k?"none":"";});play(it[0],true);if(window.matchMedia&&window.matchMedia("(prefers-reduced-motion: reduce)").matches)return;setInterval(function(){if(document.hidden)return;play(it[i],false);it[i].style.display="none";i=(i+1)%it.length;it[i].style.display="";play(it[i],true);},9000);})();</script>`;
function extAdsSideHtml(d, side) {
  const ads = extAdsFor(d, side);
  return ads.length ? `<div class="sc-extad-stack">${ads.map((a) => extAdHtml(a, "sc-extad-side")).join("")}</div>${EXT_AD_ROTATE_JS}` : "";
}
// עמודות מודעות חיצוניות בשולי המסך (מסכים רחבים, מעל 1600px) - נפרדות לגמרי מכרטיסי העסקים. מנהלת מחוברת רואה מסגרת "מקום פנוי".
function extAdsEdgeHtml(d, side, isAdmin) {
  const ads = extAdsFor(d, side);
  const inner = ads.length
    ? `<div class="sc-extad-edgebox">${ads.map((a) => extAdHtml(a, "sc-extad-edge-ad")).join("")}</div>${EXT_AD_ROTATE_JS}`
    : (isAdmin ? `<a class="sc-extad-ph" href="/admin#ext-ads">מקום פנוי למודעה חיצונית<br><b>${side === "right" ? "שול ימין" : "שול שמאל"}</b><br>מומלץ 400×800<br><span>(רק את רואה את זה)</span></a>` : "");
  return inner ? `<aside class="sc-edge sc-edge-${side}" aria-label="מודעות">${inner}</aside>` : "";
}
// פס מודעה דק בטלפון (מסכים עד 960px) - בראש תוכן העמוד, מתחלף אם יש כמה. במסכים גדולים לא מוצג (שם יש מודעות בשוליים).
function extAdsMobileHtml(d) {
  // בכרטיס עסק של עצמאית (/freelancer/...) אין פס מודעה בראש העמוד - הוא הפריע (לפי בקשה מפורשת).
  if (extAdPageKey(mode.currentPath()) === "business") return "";
  let ads = extAdsFor(d, "mobile");
  let fit = false;
  if (!ads.length) {
    fit = true;
    // אין מודעה ייעודית לטלפון - מציגים בפס את מודעות השוליים (ימין/שמאל) כדי שגם בטלפון יראו אותן.
    const seen = new Set();
    ads = [...extAdsFor(d, "right"), ...extAdsFor(d, "left")].filter((a) => { const k = a.id || a.img; if (seen.has(k)) return false; seen.add(k); return true; });
  }
  return ads.length ? `<div class="sc-extad-mob${fit ? " sc-extad-fit" : ""}"><div class="sc-extad-mobbox">${ads.map((a) => extAdHtml(a, "sc-extad-m")).join("")}</div>${EXT_AD_ROTATE_JS}</div>` : "";
}
function homeExtAdHtml(d) {
  const ads = extAdsFor(d, "home");
  return ads.length ? `<div class="sc-extad-home-wrap">${ads.map((a) => extAdHtml(a, "sc-extad-home")).join("")}</div>${EXT_AD_ROTATE_JS}` : "";
}

function sidebarColumnsHtml(d) {
  if (mode.isNetfree()) {
    // מודעות/נותנות חסות של נטפרי נפרדות לגמרי מהאתר הראשי - דגלים משלהן (netfreeSponsor / netfreeAd).
    const ok = (f) => mode.freelancerVisible(f);
    const nfItems = [
      ...d.freelancers.filter((f) => ok(f) && f.netfreeSponsor).map((f) => ({ f, kind: "sponsor" })),
      ...d.freelancers.filter((f) => ok(f) && f.netfreeAd && !f.netfreeSponsor).map((f) => ({ f, kind: "ad" })),
    ];
    const nfCard = (it) => (it.kind === "sponsor" ? sponsorCardHtml(it.f, d) : adCardHtml(it.f, d, null));
    const nfCol = (list, cls) => (!list.length && !extAdsFor(d, cls === "side-col-right" ? "right" : "left").length) ? "" : `<div class="side-col ${cls}">${extAdsSideHtml(d, cls === "side-col-right" ? "right" : "left")}<div class="side-stack">${list.map(nfCard).join("")}</div></div>`;
    return nfCol(nfItems.filter((_, i) => i % 2 === 0), "side-col-right") + nfCol(nfItems.filter((_, i) => i % 2 === 1), "side-col-left");
  }
  const eligible = (f) => f.status === "approved" && f.active !== false;
  const sponsors = d.freelancers.filter((f) => eligible(f) && f.isLeadingBusiness).map((f) => ({ f, listing: null, kind: "sponsor" }));
  const freelancerAds = d.freelancers.filter((f) => eligible(f) && isCurrentlyAdvertisedForSidebar(f) && !f.isLeadingBusiness).map((f) => ({ f, listing: null, kind: "ad" }));
  // An additional listing can be advertised on its own, independently of whether her main
  // profile is advertised - so this scans every approved freelancer's additionalListings too.
  const listingAds = [];
  d.freelancers.forEach((f) => {
    if (!eligible(f)) return;
    (f.additionalListings || []).forEach((l) => {
      if (l.status === "approved" && l.isAdvertised) listingAds.push({ f, listing: l, kind: "ad" });
    });
  });
  const combined = [...sponsors, ...freelancerAds, ...listingAds];
  const right = combined.filter((_, i) => i % 2 === 0);
  const left = combined.filter((_, i) => i % 2 === 1);
  const cardHtml = (item) => (item.kind === "sponsor" ? sponsorCardHtml(item.f, d) : adCardHtml(item.f, d, item.listing));
  const col = (list, cls) => `
  <div class="side-col ${cls}">
    ${extAdsSideHtml(d, cls === "side-col-right" ? "right" : "left")}
    <div class="side-stack">${list.length ? list.map(cardHtml).join("") : ""}</div>
  </div>`;
  return col(right, "side-col-right") + col(left, "side-col-left");
}

// פס הסטטוסים הקבוע (2026-09-02) - מוצג בכל עמוד באתר (מוזרק ב-page() למטה, אחרי </footer>,
// כי הוא position:fixed ולא אמור להשפיע על הפריסה/הגלילה של שום עמוד). מקבץ סטטוסים פעילים
// (עדיין לא פגים) לפי עצמאית - עיגול אחד לכל עצמאית, לא לכל קובץ, כדי שזה יתנהג כמו "סטורי"
// אמיתי (עד 3 קבצים שלה מוצגים ברצף אחרי לחיצה על העיגול שלה, ר' scOpenStatusViewer). לא
// נוגעת בדיסק ולא שומרת - זה רק סינון תצוגה טהור; הניקוי בפועל (מחיקת קבצים שפגו) קורה בצד
// שרת ב-pruneFreelancerStatuses (server.js), לא כאן.
// רשימת עיגולי הסטטוסים של העצמאיות ({name, html}) - משותפת לפס הצף (statusRailHtml) ולפינת
// הסטטוסים בדף הבית (homeStatusesHtml ב-server.js), כדי ששניהם יציגו בדיוק אותם נתונים.
function statusCirclesList(d) {
  if (!d.settings.freelancerStatusesEnabled) return [];
  const now = Date.now();
  const active = (d.freelancerStatuses || []).filter((s) => new Date(s.expiresAt).getTime() > now);
  if (!active.length) return [];
  const byFreelancer = {};
  active.forEach((s) => { (byFreelancer[s.freelancerId] = byFreelancer[s.freelancerId] || []).push(s); });
  return Object.keys(byFreelancer).map((fid) => {
    const f = d.freelancers.find((x) => x.id === fid);
    if (!f || f.status !== "approved" || f.active === false) return null;
    const items = byFreelancer[fid].slice().sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
      .map((it) => ({ id: it.id, type: it.type, url: it.url, heartCount: it.heartCount || 0 }));
    const name = f.businessName || f.name || "";
    const avatar = f.logoDataUri || f.photoDataUri;
    return { name, html: `<div class="sc-status-circle" data-items="${esc(JSON.stringify(items))}" data-name="${esc(name)}" data-freelancer-id="${esc(f.id)}" onclick="scOpenStatusViewer(this)" title="${esc(name)}" role="button" tabindex="0">
      ${avatar ? `<img src="${esc(avatar)}" alt="${esc(name)}" />` : `<div class="sc-status-circle-fallback">${esc(name.trim().charAt(0) || "?")}</div>`}
    </div>` };
  }).filter(Boolean);
}
function statusRailHtml(d) {
  const list = statusCirclesList(d);
  if (!list.length) return "";
  const positionClass = d.settings.freelancerStatusesPosition === "side" ? "sc-status-side" : "sc-status-bottom";
  return `<div class="sc-status-rail ${positionClass}" id="scStatusRail">${list.map((x) => x.html).join("")}</div>`;
}

// תיאור ברירת מחדל (meta description) לכל עמוד שלא מעביר description משלו - נבחר עמודים
// חשובים (בית, חיפוש, פרופיל עצמאית) מעבירים תיאור ממוקד יותר, ר' קריאות ל-page() ב-server.js.
const SITE_DEFAULT_DESCRIPTION = "SheCan - קהילת העצמאיות בישראל. כל העסקים, כל התחומים, במקום אחד. מצאי בעלת עסק עצמאית לפי תחום ועיר, קבלי הטבה בלעדית וסגרי איתה עסקה ישירות באתר.";
// הזרקה בטוחה של JSON-LD (נתונים מובנים לגוגל, ר' page() למטה) לתוך <script type="application/ld+json">
// - ה-"</" היחיד שצריך להיזהר ממנו הוא אם טקסט חופשי שהיא כתבה (למשל תיאור עסק) מכיל במקרה
// את הרצף "</script>", מה שהיה סוגר את התגית מוקדם מדי ושובר את שאר הדף; JSON.stringify לבד
// לא מטפל בזה כי זה שובר HTML, לא JSON.
function jsonLdScriptHtml(data) {
  if (!data) return "";
  return `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>`;
}
// noSidebars is used for private back-office screens (admin, freelancer/customer
// dashboards) - the sponsor/ad slots are a public-marketing feature for visitor-facing
// pages, and forcing them into the narrower back-office layouts was pushing those pages'
// own wide content (like the admin freelancers table) past the page edge.
// תוספות SEO (נוסף 2026-08-27, לפי בקשה מפורשת - "שהאתר יופיע כמה שיותר למעלה בגוגל" ברגע
// שהיא תפתח אותו למנועי חיפוש): description/canonicalUrl/ogImage/jsonLd הם כולם אופציונליים,
// עם ברירת מחדל סבירה כשלא מועברים - כך שאף קריאה קיימת ל-page() באתר (יש עשרות) לא נשברת,
// ורק העמודים החשובים ביותר לדירוג (בית, חיפוש, פרופיל עצמאית) מעבירים גרסה מותאמת.
function page({ title, session, body, query, noSidebars, wide, description, canonicalUrl, ogImage, jsonLd, home, catBar }) {
  const d = db.load();
  const searchEngineVisible = d.settings.searchEngineVisible;
  const metaDescription = mode.isNetfree()
    ? (description || d.settings.netfreeDescription || `${mode.brandName()} - מדריך עסקים של עצמאיות בישראל, לפי תחום ועיר.`)
    : (description || SITE_DEFAULT_DESCRIPTION);
  // Whether the logged-in customer/freelancer opted into push notifications (checkbox at
  // signup/join) - drives the quiet auto-subscribe flow in the script block below, since
  // there's no standing "enable notifications" nav button anymore.
  let wantsPush = false;
  if (session && session.role === "customer") {
    const c = d.customers.find((x) => x.id === session.id);
    wantsPush = !!(c && c.wantsPushNotifications);
  } else if (session && session.role === "freelancer") {
    const f = d.freelancers.find((x) => x.id === session.id);
    wantsPush = !!(f && f.wantsPushNotifications);
  }
  const NF = mode.isNetfree();
  let favScriptHtml = "";
  if (!NF && session && session.role === "customer") {
    const favCustomer = d.customers.find((x) => x.id === session.id);
    favScriptHtml = `<script>window.SC_FAV_KEYS=${JSON.stringify((favCustomer && favCustomer.favorites) || []).replace(/</g, "\\u003c")};</script>`;
  }
  const siteName = NF ? mode.brandName() : "SheCan";
  const mainHtmlRaw = noSidebars
    ? `${flashHtml(query)}${body}`
    : `<div class="page-with-sidebars">${extAdsEdgeHtml(d, "right", !NF && session && session.role === "admin")}<div class="main-col">${extAdsMobileHtml(d)}${flashHtml(query)}${body}</div>${sidebarColumnsHtml(d)}${extAdsEdgeHtml(d, "left", !NF && session && session.role === "admin")}</div>`;
  const mainHtml = NF ? mode.sanitizeHtml(mainHtmlRaw) : mainHtmlRaw;
  // מצב "חלון קופץ" (embed=1): הפרופיל נטען בתוך iframe בחלון הקופץ של הכרטיסים (scOpenCardModal),
  // לכן מסתירים את כל מסגרת האתר (תפריט, תחתית, עמודות צד, באנרים, כפתורים צפים) ומשאירים רק תוכן.
  const EMBED = !NF && !!(query && typeof query.get === "function" && query.get("embed") === "1");
  const embedHead = EMBED ? `<base target="_top" /><meta name="robots" content="noindex, nofollow" /><style>.site-header-sticky,.sc-bottom-nav,.site-footer,.top-banner-wrap,.side-col,.sc-a11y-widget,.sc-support-widget,#scCookieBanner,.sc-bottom-banner,.sc-status-rail,.skip-link,.cat-bar,.sc-install-banner,nav.breadcrumb{display:none !important;}body{padding-bottom:0 !important;}.page-with-sidebars{display:block !important;}.page-with-sidebars .main-col{width:auto;}main .container{padding-top:58px;}</style>` : "";
  const pageHtml = `<!doctype html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(title)} | ${esc(siteName)}</title>
${(NF ? mode.indexable() : searchEngineVisible) ? ((NF || EMBED) ? "" : '<meta name="robots" content="index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1" />') : '<meta name="robots" content="noindex, nofollow" />'}
${NF ? "" : '<link rel="alternate" type="text/markdown" href="/llms.txt" title="SheCan - תקציר לבינה מלאכותית" />'}
<meta name="description" content="${esc(metaDescription)}" />
${canonicalUrl ? `<link rel="canonical" href="${esc(canonicalUrl)}" />` : ""}
<meta property="og:site_name" content="${esc(siteName)}" />
<meta property="og:type" content="website" />
<meta property="og:locale" content="he_IL" />
<meta property="og:title" content="${esc(title)} | ${esc(siteName)}" />
<meta property="og:description" content="${esc(metaDescription)}" />
${canonicalUrl ? `<meta property="og:url" content="${esc(canonicalUrl)}" />` : ""}
${ogImage ? `<meta property="og:image" content="${esc(ogImage)}" />` : ""}
<meta name="twitter:card" content="${ogImage ? "summary_large_image" : "summary"}" />
<meta name="twitter:title" content="${esc(title)} | ${esc(siteName)}" />
<meta name="twitter:description" content="${esc(metaDescription)}" />
${ogImage ? `<meta name="twitter:image" content="${esc(ogImage)}" />` : ""}
${jsonLdScriptHtml(jsonLd)}
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="https://fonts.googleapis.com/css2?family=Heebo:wght@200;300;400;500;600;700;800&family=Rubik:wght@500;600;700;800;900&family=Assistant:wght@300;400;500;600;700;800${NF ? "" : "&family=Amatic+SC:wght@400"}&display=swap" rel="stylesheet" />
${NF ? `<style>${NF_AMATIC_FONT_CSS}</style>` : ""}
<!-- Installable-app (PWA) support: manifest + icons + iOS-specific meta tags (iOS Safari
     ignores the manifest for some of this and needs its own tags to behave like an app when
     added to the home screen). -->
${NF ? "" : '<link rel="manifest" href="/manifest.json" />'}
<!-- Tells the browser this site is light-only, so Android Chrome/Samsung Internet's automatic
     "force dark" mode doesn't try to auto-invert colors on unstyled/gap areas (a very common
     cause of light backgrounds - especially in the corner gaps around a border-radius photo -
     rendering as black on some phones, even though no black is ever set anywhere in our own
     CSS). See matching color-scheme rule in :root below. -->
<meta name="color-scheme" content="light" />
<meta name="theme-color" content="#9a8e81" />
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png" />
<meta name="apple-mobile-web-app-capable" content="yes" />
<meta name="apple-mobile-web-app-status-bar-style" content="default" />
<meta name="apple-mobile-web-app-title" content="${esc(siteName)}" />
<style>${CSS}</style>
${embedHead}
<style>body{background-color:#F9F4EE;}</style>
${d.settings.siteBackgroundImageDataUri ? `<style>body::before{content:"";position:fixed;inset:0;z-index:-1;pointer-events:none;background:url('${imgSrc(d.settings.siteBackgroundImageDataUri) || ""}') top center/cover no-repeat;opacity:.34;}</style>` : ""}
</head>
<body>
<a href="#main-content" class="skip-link">דלגי לתוכן הראשי</a>
${session && session.actAs ? `<div class="sc-actas-bar" role="status" style="background:#2F2A27;color:#fff;padding:8px 12px;text-align:center;font-size:14px;line-height:1.5;"><span>🔧 מצב מנהלת: את פועלת כרגע בתור <b>${esc(session.actAs.label)}</b>. כל פעולה נרשמת בשמה.</span> <form method="post" action="/act-as/stop" style="display:inline;"><button type="submit" style="margin-inline-start:8px;background:#fff;color:#2F2A27;border:0;border-radius:999px;padding:4px 14px;font-weight:700;cursor:pointer;">חזרה למנהלת</button></form></div><form method="post" action="/act-as/stop" class="sc-actas-float" style="position:fixed;left:10px;bottom:84px;z-index:2147483000;margin:0;"><button type="submit" style="background:#2F2A27;color:#fff;border:0;border-radius:999px;padding:9px 14px;font-weight:700;box-shadow:0 4px 14px rgba(0,0,0,.35);cursor:pointer;">🔧 חזרה למנהלת</button></form>` : ""}
${nav(session, { home: !!home, catBar: !!catBar, noRail: !!noSidebars })}
${favScriptHtml}${NF ? "<script>window.SC_NO_CARD_MODAL=1;</script>" : ""}
<main id="main-content" tabindex="-1">
<div class="container${!noSidebars ? " sc-wide" : ""}">
${mainHtml}
</div>
</main>
${(!NF && !d.settings.driversAdDataUri && session && session.role === "admin") ? `<a class="sc-drv-ph" href="/admin">מקום פנוי למודעת הדרייברים (פס רחב על כל תחתית האתר, מומלץ 1600×160) - להעלאה בניהול. (רק את רואה את זה)</a>` : ""}
${(!NF && d.settings.driversAdDataUri) ? (() => { const tel = /^[0-9+*#]{3,20}$/.test(d.settings.driversAdPhone || "") ? d.settings.driversAdPhone : ""; const href = tel ? `tel:${tel}` : (d.settings.driversAdLink || ""); const attrs = tel ? `href="${esc(href)}" aria-label="חיוג מהיר"` : `href="${esc(href)}" target="_blank" rel="noopener sponsored"`; return `<div class="sc-drv-ad"><${href ? "a " + attrs : "div"}><img src="${esc(d.settings.driversAdDataUri)}" alt="מודעה - דרייברים" loading="lazy" /></${href ? "a" : "div"}></div>`; })() : ""}
${footer()}
<div class="sc-lightbox-overlay" id="scLightbox" onclick="scCloseLightbox(event)" role="dialog" aria-label="תצוגת תמונה מוגדלת" aria-modal="true">
  <button type="button" class="sc-lightbox-nav sc-lightbox-prev" id="scLightboxPrev" onclick="scLightboxStep(event,1)" style="display:none;" aria-label="התמונה הקודמת">›</button>
  <img id="scLightboxImg" src="" alt="" />
  <button type="button" class="sc-lightbox-nav sc-lightbox-next" id="scLightboxNext" onclick="scLightboxStep(event,-1)" style="display:none;" aria-label="התמונה הבאה">‹</button>
</div>
${(NF || home) ? "" : statusRailHtml(d)}
${NF ? "" : `<div class="sc-status-viewer-overlay" id="scStatusViewer" onclick="scCloseStatusViewer(event)" role="dialog" aria-label="צפייה בסטטוס" aria-modal="true">
  <button type="button" class="sc-status-viewer-close" onclick="event.stopPropagation();scCloseStatusViewerBtn();" aria-label="סגירה">✕</button>
  <button type="button" class="sc-status-viewer-nav sc-status-viewer-prev" id="scStatusViewerPrev" onclick="event.stopPropagation();scStatusViewerStep(1);" style="display:none;" aria-label="הקודם">›</button>
  <div id="scStatusViewerMedia" onclick="event.stopPropagation();"></div>
  <button type="button" class="sc-status-viewer-nav sc-status-viewer-next" id="scStatusViewerNext" onclick="event.stopPropagation();scStatusViewerStep(-1);" style="display:none;" aria-label="הבא">‹</button>
  <div class="sc-status-viewer-actions" onclick="event.stopPropagation();">
    <span class="sc-status-viewer-name" id="scStatusViewerName"></span>
    <button type="button" id="scStatusViewerHeartBtn" class="btn btn-small" onclick="scHeartStatus(this)">🤍 <span id="scStatusViewerHeartCount">0</span></button>
    <button type="button" id="scStatusViewerShareBtn" class="btn btn-small btn-outline" onclick="scShareCommunityItem(this)">שיתוף</button>
    <a id="scStatusViewerProfileLink" href="#" class="btn btn-small">למעבר לפרופיל שלה</a>
  </div>
</div>`}
<script>
// ---- Make error messages impossible to miss: scroll straight to the error banner and give
// it a brief attention "shake" on load - important on long forms (like the freelancer signup)
// on a phone, where a plain banner at the top can easily go unnoticed if the page doesn't
// happen to load scrolled all the way up. ----
document.addEventListener("DOMContentLoaded", function () {
  var errBanner = document.querySelector(".flash-err, .sc-notice-top");
  if (!errBanner) return;
  errBanner.scrollIntoView({ behavior: "smooth", block: "center" });
  errBanner.classList.add("sc-flash-attention");
  if (navigator.vibrate) { try { navigator.vibrate(120); } catch (e) {} }
});

// ---- Admin dashboard: make every top-level panel collapsible, collapsed by default, so a
// section with a long list (lots of reviews, lots of pending items) doesn't force scrolling
// past it every time - remembers each panel's open/closed state per browser via localStorage,
// keyed by its title text, so re-opening "מחכות לאישור שלך" once keeps it open on later visits
// until she closes it again. Only runs on pages that actually have a .sc-admin-page wrapper
// (the admin dashboard), so it never touches ordinary .panel cards elsewhere on the site.
//
// On top of that, builds one compact "square tiles" menu at the very top of the page, one tile
// per section title, with a search box above it that filters the tiles live by title text (plain
// substring match, same simple approach as scFilterAdminFreelancers below) - per explicit
// request, so the whole dashboard opens short and scannable instead of a long stack of
// full-width collapsed bars, and a specific section can be found by typing its name instead of
// hunting for it by eye. Clicking a tile opens that section (if it was closed) and scrolls to
// it - the tiles are just a shortcut on top of the same collapse/expand mechanism above, not a
// separate system, so a section opened from a tile still remembers its open state normally. ----
function scSetupAdminCollapsibles() {
  var root = document.querySelector(".sc-admin-page");
  if (!root) return;
  var panels = root.querySelectorAll(":scope > .panel");
  var menuItems = [];
  panels.forEach(function (panel, i) {
    var h3 = panel.querySelector(":scope > h3");
    if (!h3) return;
    var titleText = h3.textContent.trim();
    // update154: המספר בסוגריים בכותרת ("מחכות לאישור שלך (3)") משתנה בכל הרשמה חדשה - אם הוא
    // חלק מהמפתח, מצב הפתיחה נשכח בכל שינוי והאזור חוזר להיות מקופל ("אין לי איך לראות את
    // ההרשמה"). לכן המפתח בלי המספר, ואזור שמחכה לה לפעולה (data-badge > 0) נפתח מעצמו.
    var key = "scAdminPanelOpen:" + titleText.replace(/\\s*\\(\\d+\\)\\s*$/, "");
    if (!panel.id) panel.id = "scAdminPanel" + i;
    var bodyWrap = document.createElement("div");
    bodyWrap.className = "sc-panel-body";
    var node = h3.nextSibling;
    var toMove = [];
    while (node) { toMove.push(node); node = node.nextSibling; }
    toMove.forEach(function (n) { bodyWrap.appendChild(n); });
    panel.appendChild(bodyWrap);
    var toggle = document.createElement("span");
    toggle.className = "sc-panel-toggle";
    h3.appendChild(toggle);
    var isOpen = false;
    try { isOpen = localStorage.getItem(key) === "1"; } catch (e) {}
    if ((panel.id === "pending-approvals" || panel.id === "jobs-admin") && (parseInt(panel.getAttribute("data-badge") || "0", 10) || 0) > 0) isOpen = true;
    function applyState(open) {
      bodyWrap.style.display = open ? "" : "none";
      toggle.textContent = open ? "−" : "+";
    }
    applyState(isOpen);
    function toggleOpen() {
      isOpen = !isOpen;
      applyState(isOpen);
      try { localStorage.setItem(key, isOpen ? "1" : "0"); } catch (e) {}
    }
    h3.addEventListener("click", toggleOpen);
    // data-badge (set server-side, see server.js's admin route) marks panels that need
    // Sapir's action right now - pending freelancer approvals, unread contact messages, etc.
    // (as opposed to plain informational totals, which don't get this attribute at all) - the
    // number becomes a small red badge on this panel's quick-nav tile below.
    var badge = parseInt(panel.getAttribute("data-badge") || "0", 10) || 0;
    menuItems.push({
      id: panel.id, title: titleText, badge: badge,
      openIfClosed: function () { if (!isOpen) toggleOpen(); },
    });
  });

  if (!menuItems.length) return;
  var menuWrap = document.createElement("div");
  menuWrap.className = "sc-admin-menu";
  var searchRow = document.createElement("div");
  searchRow.className = "sc-admin-menu-search";
  var searchInput = document.createElement("input");
  searchInput.type = "text";
  searchInput.id = "scAdminMenuSearch";
  searchInput.placeholder = "🔍 חיפוש כותרת...";
  searchRow.appendChild(searchInput);
  var grid = document.createElement("div");
  grid.className = "sc-admin-menu-grid";
  var emptyMsg = document.createElement("div");
  emptyMsg.className = "sc-admin-menu-empty";
  emptyMsg.textContent = "לא נמצאה כותרת מתאימה.";
  emptyMsg.style.display = "none";
  menuItems.forEach(function (item) {
    var tile = document.createElement("button");
    tile.type = "button";
    tile.className = "sc-admin-menu-tile";
    var labelSpan = document.createElement("span");
    labelSpan.textContent = item.title;
    tile.appendChild(labelSpan);
    if (item.badge > 0) {
      tile.classList.add("has-badge");
      var badgeSpan = document.createElement("span");
      badgeSpan.className = "sc-admin-menu-badge";
      badgeSpan.textContent = item.badge > 99 ? "99+" : String(item.badge);
      tile.appendChild(badgeSpan);
    }
    tile.addEventListener("click", function () {
      item.openIfClosed();
      var target = document.getElementById(item.id);
      if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    item.tileEl = tile;
    grid.appendChild(tile);
  });
  grid.appendChild(emptyMsg);
  menuWrap.appendChild(searchRow);
  menuWrap.appendChild(grid);
  root.insertBefore(menuWrap, root.firstChild);

  searchInput.addEventListener("input", function () {
    var q = searchInput.value.trim().toLowerCase();
    var anyShown = false;
    menuItems.forEach(function (item) {
      var match = !q || item.title.toLowerCase().indexOf(q) !== -1;
      item.tileEl.style.display = match ? "" : "none";
      if (match) anyShown = true;
    });
    emptyMsg.style.display = anyShown ? "none" : "";
  });
}
document.addEventListener("DOMContentLoaded", scSetupAdminCollapsibles);

var SC_SUBCATS = ${JSON.stringify(subcatsJsMap())};
var SC_CATEGORY_ICONS = ${JSON.stringify(CATEGORY_ICONS)};
var SC_VAPID_PUBLIC_KEY = ${JSON.stringify(VAPID_PUBLIC_KEY)};
var SC_LOGGED_IN = ${JSON.stringify(!!session)};
var SC_WANTS_PUSH = ${JSON.stringify(wantsPush)};
var SC_IS_ADMIN = ${JSON.stringify(!!(session && session.role === "admin"))};
// "לתמיכה לחצי 💬" - כל עוד ספיר נמצאת באיזשהו עמוד ניהול (לא רק בשיחה עצמה), פינג שקט ברקע
// כל 20 שניות מסמן אותה "מחוברת עכשיו" (ר' isAdminOnline/POST /admin/support/heartbeat
// ב-server.js) - כדי שהכפתור הצף אצל כל גולשת יידע להראות "מחוברת" בלי שהיא צריכה לפתוח
// שיחה ספציפית קודם.
if (SC_IS_ADMIN) {
  (function scSupportHeartbeat(){
    fetch("/admin/support/heartbeat", { method: "POST" }).catch(function(){});
  })();
  setInterval(function(){
    fetch("/admin/support/heartbeat", { method: "POST" }).catch(function(){});
  }, 20000);
}
// תזכורת תודה קטנה לספיר, פעם ב-10 דקות כל עוד היא באזור הניהול - לפי בקשה מפורשת 2026-08-30.
// מבוססת על "מזמור לתודה" (תהלים ק'), נעלמת לבד אחרי חצי דקה או בלחיצה על "תודה 🙏".
if (SC_IS_ADMIN) {
  var scGratitudeMessages = [
    "הכל משמיים 🙏 את בדיוק במקום שאת אמורה להיות בו עכשיו.",
    "רגע קטן להגיד תודה - על היום הזה, ועל כל מה שבנית עד כה.",
    "לפני שממשיכים - תודה. על העבודה, על הכוח, ועל כל מי שאת עוזרת לה דרך SheCan.",
    "אל תשכחי להגיד תודה היום - גם על הדברים הקטנים.",
  ];
  function scShowGratitudeToast(){
    if (document.getElementById("scGratitudeToast")) return;
    var msg = scGratitudeMessages[Math.floor(Math.random() * scGratitudeMessages.length)];
    var div = document.createElement("div");
    div.id = "scGratitudeToast";
    div.className = "sc-gratitude-toast";
    div.innerHTML =
      '<div style="font-weight:800;margin-bottom:6px;">🙏 תזכורת קטנה</div>' +
      '<div>' + msg + '</div>' +
      '<div class="muted" style="margin-top:8px;font-size:12px;line-height:1.6;">מתוך "מזמור לתודה" (תהלים ק׳): "עִבְדוּ אֶת ה׳ בְּשִׂמְחָה... כִּי טוֹב ה׳, לְעוֹלָם חַסְדּוֹ".</div>' +
      '<button type="button" class="btn btn-small" style="margin-top:10px;width:100%;">תודה 🙏</button>';
    div.querySelector("button").addEventListener("click", function(){ div.remove(); });
    document.body.appendChild(div);
    setTimeout(function(){ if (div.parentNode) div.parentNode.removeChild(div); }, 30000);
  }
  setInterval(scShowGratitudeToast, 10 * 60 * 1000);
}
// וידג'ט צף "שיחות תמיכה ממתינות" - לפי בקשה מפורשת 2026-08-30 ("שים את השיחה פתוחה כזה
// בצד במוקטן כדי שאזכור לענות לה") - מוצג בכל עמוד ניהול (לא רק ב-/admin עצמו), ניזון מ-GET
// /admin/support/open-summary (server.js, גם מפעיל שם את בדיקת תזכורת חצי השעה). נעלם לגמרי
// כשאין אף שיחה ממתינה. מצב "מוקטן/מורחב" נשמר ב-localStorage כדי שלא "יקפוץ" בחזרה בכל טעינת
// עמוד אחרי שהיא כיווצה אותו.
if (SC_IS_ADMIN) {
  var scSupportWidgetEl = null;
  function scRenderSupportWidget(threads){
    if (!threads || !threads.length) {
      if (scSupportWidgetEl && scSupportWidgetEl.parentNode) scSupportWidgetEl.parentNode.removeChild(scSupportWidgetEl);
      scSupportWidgetEl = null;
      return;
    }
    var minimized = false;
    try { minimized = localStorage.getItem("scSupportWidgetMinimized") === "1"; } catch (e) {}
    if (!scSupportWidgetEl) {
      scSupportWidgetEl = document.createElement("div");
      scSupportWidgetEl.className = "sc-support-open-widget";
      document.body.appendChild(scSupportWidgetEl);
    }
    var head = document.createElement("div");
    head.className = "sc-support-open-widget-head";
    head.innerHTML = "<span>💬 " + threads.length + " שיחות ממתינות למענה</span><span>" + (minimized ? "▾" : "▴") + "</span>";
    head.addEventListener("click", function(){
      var next = !minimized;
      try { localStorage.setItem("scSupportWidgetMinimized", next ? "1" : "0"); } catch (e) {}
      scRenderSupportWidget(threads);
    });
    var wrap = document.createElement("div");
    wrap.appendChild(head);
    if (!minimized) {
      var bodyEl = document.createElement("div");
      bodyEl.className = "sc-support-open-widget-body";
      threads.slice(0, 8).forEach(function(t){
        var item = document.createElement("div");
        item.className = "sc-support-open-item";
        var waitLabel = t.waitingMinutes >= 60 ? Math.round(t.waitingMinutes / 60) + " שעות" : t.waitingMinutes + " דק'";
        item.innerHTML =
          '<a href="' + t.url + '">' + t.name.replace(/</g, "&lt;") + (t.unread > 1 ? " (" + t.unread + " חדשות)" : "") + '</a>' +
          '<div class="muted" style="font-size:12px;">' + t.lastText.replace(/</g, "&lt;") + '</div>' +
          '<div class="muted" style="font-size:11px;margin-top:2px;">⏳ ' + waitLabel + ' בלי מענה</div>';
        bodyEl.appendChild(item);
      });
      wrap.appendChild(bodyEl);
    }
    scSupportWidgetEl.innerHTML = "";
    scSupportWidgetEl.appendChild(wrap);
  }
  function scPollSupportWidget(){
    fetch("/admin/support/open-summary", { headers: { "Accept": "application/json" } })
      .then(function(r){ return r.json(); })
      .then(function(data){ scRenderSupportWidget(data.threads || []); })
      .catch(function(){});
  }
  scPollSupportWidget();
  setInterval(scPollSupportWidget, 20000);
}
var SC_CITIES = ${JSON.stringify(d.cities.map((c) => ({ id: c.id, name: c.name })))};

// ---- City picker: a searchable text field instead of a giant dropdown (the cities list
// has grown to 100+ entries) - types filter a short suggestion list, click/tap picks one and
// fills the hidden cityId/city field the form actually submits. Falls back gracefully to
// "no city selected" if she types something that doesn't match anything (same as leaving a
// plain <select> on its blank option).
function scSetupCityAutocomplete(wrap) {
  var input = wrap.querySelector(".city-autocomplete-input");
  var hidden = wrap.querySelector(".city-autocomplete-hidden");
  var list = wrap.querySelector(".city-autocomplete-list");
  function renderList(filterText) {
    var f = (filterText || "").trim();
    var matches = f
      ? SC_CITIES.filter(function (c) { return c.name.indexOf(f) !== -1; }).slice(0, 12)
      : SC_CITIES.slice(0, 12);
    if (!matches.length) {
      list.innerHTML = '<div class="city-autocomplete-empty">לא נמצאה עיר תואמת</div>';
    } else {
      list.innerHTML = matches.map(function (c) {
        return '<div class="city-autocomplete-item" data-id="' + c.id + '" data-name="' + c.name.replace(/"/g, "&quot;") + '">' + c.name + "</div>";
      }).join("");
    }
    list.hidden = false;
  }
  input.addEventListener("focus", function () { renderList(input.value); });
  // מזהה את העיר מהטקסט שבשדה גם אם היא לא נבחרה מהרשימה (הקלדה מלאה, חזרה לעיר השמורה, או
  // התאמה יחידה) - כך שעיר שנראית בשדה אף פעם לא "נעלמת" ונשלחת ריקה (באג שדווח בעדכון פרופיל).
  function resolveCity() {
    var t = (input.value || "").trim();
    if (!t) { hidden.value = ""; return; }
    var origId = input.getAttribute("data-orig-id"), origName = (input.getAttribute("data-orig-name") || "").trim();
    if (origId && origName && t === origName) { hidden.value = origId; return; }
    var exact = SC_CITIES.filter(function (c) { return c.name === t; });
    if (exact.length) { hidden.value = exact[0].id; return; }
    var part = SC_CITIES.filter(function (c) { return c.name.indexOf(t) !== -1; });
    hidden.value = part.length === 1 ? part[0].id : "";
  }
  input.addEventListener("input", function () { hidden.value = ""; resolveCity(); renderList(input.value); });
  function resolveAndShow() {
    resolveCity();
    if (hidden.value) {
      var m = SC_CITIES.filter(function (c) { return String(c.id) === String(hidden.value); })[0];
      if (m && input.value.trim() !== m.name) input.value = m.name;
    }
  }
  input.addEventListener("change", resolveAndShow);
  input.addEventListener("blur", function () { setTimeout(resolveAndShow, 150); });
  var parentForm = input.form;
  if (parentForm) parentForm.addEventListener("submit", resolveAndShow, true);
  // mousedown (not click) fires before the input's blur, so the tap on a suggestion
  // registers before the list gets hidden - this matters on mobile too, where touches
  // are reported as mousedown/mouseup as well.
  list.addEventListener("mousedown", function (e) {
    var item = e.target.closest(".city-autocomplete-item");
    if (!item || !item.getAttribute("data-id")) return;
    input.value = item.getAttribute("data-name");
    hidden.value = item.getAttribute("data-id");
    list.hidden = true;
  });
  document.addEventListener("click", function (e) {
    if (!wrap.contains(e.target)) list.hidden = true;
  });
}
document.addEventListener("DOMContentLoaded", function () {
  document.querySelectorAll(".city-autocomplete").forEach(scSetupCityAutocomplete);
});

// ---- טיוטת טופס: בטופס עם data-sc-draft, כל מה שהוקלד (חוץ מקבצים וסיסמאות) נשמר בדפדפן ברגע
// השליחה. אם השרת החזיר הודעת שגיאה (?err=) - הכול חוזר למקומו בטופס, ומוצגת הודעה שהתמונות
// צריכות לעלות מחדש. כשהשמירה מצליחה (?ok=) הטיוטה נמחקת.
document.addEventListener("DOMContentLoaded", function () {
  var forms = document.querySelectorAll("form[data-sc-draft]");
  if (!forms.length) return;
  var qs = new URLSearchParams(location.search);
  Array.prototype.forEach.call(forms, function (form) {
    var key = "scDraft:" + form.getAttribute("data-sc-draft");
    function snap() {
      var out = [];
      Array.prototype.forEach.call(form.elements, function (el) {
        if (!el.name || el.disabled) return;
        var t = (el.type || "").toLowerCase();
        if (t === "file" || t === "password" || t === "submit" || t === "button" || el.name === "website") return;
        out.push({ n: el.name, v: el.value, c: !!el.checked, k: (t === "checkbox" || t === "radio") ? 1 : 0 });
      });
      return out;
    }
    form.addEventListener("submit", function () {
      try { localStorage.setItem(key, JSON.stringify({ ts: Date.now(), f: snap() })); } catch (e) {}
    });
    if (qs.get("ok")) { try { localStorage.removeItem(key); } catch (e) {} return; }
    if (!qs.get("err")) return;
    var data = null;
    try { data = JSON.parse(localStorage.getItem(key) || "null"); } catch (e) {}
    if (!data || !data.f || Date.now() - data.ts > 3600 * 1000) return;
    try { localStorage.removeItem(key); } catch (e) {}
    var els = Array.prototype.slice.call(form.elements);
    // קודם שדות רגילים ובחירות נפתחות (שינוי תחום בונה מחדש את תתי-התחומים), אחר כך תיבות סימון
    data.f.forEach(function (x) {
      if (x.k) return;
      var el = els.filter(function (e) { return e.name === x.n && !(e.type === "checkbox" || e.type === "radio" || e.type === "file"); })[0];
      if (!el) return;
      var changed = el.value !== x.v;
      el.value = x.v;
      if (changed && el.tagName === "SELECT") el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    els = Array.prototype.slice.call(form.elements);
    data.f.forEach(function (x) {
      if (!x.k) return;
      els.forEach(function (e) {
        if (e.name === x.n && (e.type === "checkbox" || e.type === "radio") && e.value === x.v) e.checked = x.c;
      });
    });
    var note = document.createElement("div");
    note.setAttribute("style", "background:#fff7e6;border:1.5px solid #f0d9a8;border-radius:12px;padding:10px 14px;margin:0 0 14px;font-size:14px;line-height:1.6;");
    note.innerHTML = "✏️ <strong>כל מה שהקלדת נשמר בטופס</strong> - תקני את מה שצריך ולחצי שמירה שוב. תמונות שהעלית: אם בהודעה למעלה כתוב שהן נשמרו - אין צורך להעלות שוב, אחרת צריך לבחור אותן מחדש.";
    form.insertBefore(note, form.firstChild);
  });
});

// ---- (update160) שמירה אוטומטית של טופס ההרשמה: כל שדה (חוץ מסיסמה וקבצים) נשמר בדפדפן תוך כדי
// הקלדה ובכל יציאה מהעמוד, ונמחק רק אחרי שההרשמה באמת הצליחה (עמוד /join/thanks). אם הטלפון
// כיבה את הדפדפן, אם הרשת נפלה או שהעמוד נטען מחדש - כשחוזרים לטופס הכול מחכה. הכול עטוף ב-try
// כדי שגלישה פרטית/חסימת אחסון לא תשבור את הטופס.
(function () {
  var KEY = "scJoinDraft2";
  var MAX_AGE = 7 * 24 * 3600 * 1000;
  if (location.pathname === "/join/thanks") { try { localStorage.removeItem(KEY); } catch (e) {} return; }
  document.addEventListener("DOMContentLoaded", function () {
    var form = document.getElementById("scJoinForm");
    if (!form || !form.hasAttribute("data-sc-joindraft")) return;
    function snap() {
      var out = [];
      Array.prototype.forEach.call(form.elements, function (el) {
        if (!el.name || el.disabled || el.name === "sc_hp_note") return;
        var t = (el.type || "").toLowerCase();
        if (t === "file" || t === "password" || t === "submit" || t === "button") return;
        out.push({ n: el.name, v: el.value, c: !!el.checked, k: (t === "checkbox" || t === "radio") ? 1 : 0 });
      });
      return out;
    }
    function hasContent(f) {
      return f.some(function (x) { return x.k ? x.c : (x.v && x.n !== "ref"); });
    }
    function save() {
      try {
        var f = snap();
        if (!hasContent(f)) return;
        localStorage.setItem(KEY, JSON.stringify({ ts: Date.now(), f: f }));
      } catch (e) {}
    }
    // שחזור - רק כשזה לא ניסיון חוזר אחרי שגיאה (אז השרת כבר החזיר את הערכים) ורק לשדות ריקים
    if (!form.hasAttribute("data-sc-retry")) {
      var data = null;
      try { data = JSON.parse(localStorage.getItem(KEY) || "null"); } catch (e) {}
      if (data && data.f && Date.now() - data.ts < MAX_AGE && hasContent(data.f)) {
        var els = Array.prototype.slice.call(form.elements);
        var restored = false;
        data.f.forEach(function (x) {
          if (x.k) return;
          var el = els.filter(function (e) { return e.name === x.n && e.type !== "checkbox" && e.type !== "radio" && e.type !== "file" && e.type !== "password"; })[0];
          if (!el || el.value || !x.v) return;
          el.value = x.v;
          restored = true;
          if (el.tagName === "SELECT") { try { el.dispatchEvent(new Event("change", { bubbles: true })); } catch (e) {} }
        });
        els = Array.prototype.slice.call(form.elements);
        data.f.forEach(function (x) {
          if (!x.k || !x.c) return;
          els.forEach(function (e) {
            if (e.name === x.n && (e.type === "checkbox" || e.type === "radio") && e.value === x.v && !e.checked) { e.checked = true; restored = true; }
          });
        });
        // פתיחת האזור "עוד פרטים" אם נשמרו בו פרטים
        if (restored) {
          Array.prototype.forEach.call(form.querySelectorAll("details.sc-join-more"), function (dt) {
            var filled = Array.prototype.some.call(dt.querySelectorAll("input,textarea,select"), function (e) {
              if (e.type === "hidden" || e.type === "file") return false;
              return (e.type === "checkbox" || e.type === "radio") ? e.checked : !!e.value;
            });
            if (filled) dt.open = true;
          });
          var note = document.createElement("div");
          note.setAttribute("style", "background:#fff7e6;border:1.5px solid #f0d9a8;border-radius:12px;padding:10px 14px;margin:0 0 12px;font-size:14px;line-height:1.6;");
          note.innerHTML = "✏️ <strong>החזרנו לך את מה שכבר מילאת</strong> - נשאר רק להקליד סיסמה ולשלוח. 💛";
          var first = form.querySelector(".sc-autosave-note");
          if (first && first.parentNode) first.parentNode.insertBefore(note, first.nextSibling);
        }
      }
    }
    var tm = null;
    function later() { clearTimeout(tm); tm = setTimeout(save, 400); }
    form.addEventListener("input", later);
    form.addEventListener("change", later);
    window.addEventListener("pagehide", save);
    document.addEventListener("visibilitychange", function () { if (document.visibilityState === "hidden") save(); });
  });
})();

// ---- Logo cropper: any <input type="file" data-sc-crop="1"> (freelancer logo uploads, on
// every form that has one - join, dashboard edit, admin on-behalf-of, extra-listing panels)
// opens a small square crop/zoom modal right after a file is picked, instead of uploading the
// raw source image as-is. Fixes logos that look bad in the round/square profile frame because
// the original file is a whole page (e.g. A4) with lots of empty background around the mark.
// Pure canvas + vanilla JS, no libraries - stays in line with the rest of the app.
function scSetupLogoCropper() {
  var CROP_BOX = 280; // on-screen crop square, css px
  var OUT_SIZE = 640; // exported square logo resolution, px
  document.querySelectorAll('input[type="file"][data-sc-crop]').forEach(function (input) {
    input.addEventListener("change", function () {
      var file = input.files && input.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function (e) {
        var img = new Image();
        img.onload = function () { scOpenCropModal(img, input, CROP_BOX, OUT_SIZE); };
        img.onerror = function () { /* not a readable image - just let the original file upload as-is */ };
        img.src = e.target.result;
      };
      reader.readAsDataURL(file);
    });
  });
}

function scOpenCropModal(img, input, boxSize, outSize) {
  var overlay = document.createElement("div");
  overlay.className = "sc-crop-overlay";
  overlay.innerHTML =
    '<div class="sc-crop-modal">' +
    "<h4>התאימי את הלוגו למסגרת</h4>" +
    '<p class="muted">גררי כדי למקם, השתמשי במחוון כדי להתקרב/להתרחק</p>' +
    '<div class="sc-crop-canvas-wrap"><canvas width="' + boxSize + '" height="' + boxSize + '"></canvas></div>' +
    '<input type="range" class="sc-crop-zoom" min="1" max="3" step="0.01" value="1" />' +
    '<div class="sc-crop-actions">' +
    '<button type="button" class="btn btn-small btn-outline sc-crop-cancel">ביטול</button>' +
    '<button type="button" class="btn btn-small sc-crop-confirm">אישור</button>' +
    "</div>" +
    '<button type="button" class="sc-crop-skip">דלגי והשתמשי בתמונה המקורית כמו שהיא</button>' +
    "</div>";
  document.body.appendChild(overlay);

  var canvas = overlay.querySelector("canvas");
  var ctx = canvas.getContext("2d");
  var zoomSlider = overlay.querySelector(".sc-crop-zoom");
  var baseScale = Math.max(boxSize / img.width, boxSize / img.height);
  var scale = baseScale;
  var offsetX = (boxSize - img.width * scale) / 2;
  var offsetY = (boxSize - img.height * scale) / 2;

  function clampOffsets() {
    var w = img.width * scale, h = img.height * scale;
    var minX = Math.min(0, boxSize - w), maxX = 0;
    var minY = Math.min(0, boxSize - h), maxY = 0;
    offsetX = Math.max(minX, Math.min(maxX, offsetX));
    offsetY = Math.max(minY, Math.min(maxY, offsetY));
  }
  function draw() {
    ctx.clearRect(0, 0, boxSize, boxSize);
    ctx.drawImage(img, offsetX, offsetY, img.width * scale, img.height * scale);
  }
  clampOffsets();
  draw();

  zoomSlider.addEventListener("input", function () {
    var cx = boxSize / 2, cy = boxSize / 2;
    // keep the same point of the image centered under the box while zooming
    var imgX = (cx - offsetX) / scale, imgY = (cy - offsetY) / scale;
    scale = baseScale * parseFloat(zoomSlider.value);
    offsetX = cx - imgX * scale;
    offsetY = cy - imgY * scale;
    clampOffsets();
    draw();
  });

  var dragging = false, lastX = 0, lastY = 0;
  function pointerPos(e) {
    if (e.touches && e.touches.length) return { x: e.touches[0].clientX, y: e.touches[0].clientY };
    return { x: e.clientX, y: e.clientY };
  }
  function onDown(e) {
    dragging = true;
    var p = pointerPos(e);
    lastX = p.x; lastY = p.y;
  }
  function onMove(e) {
    if (!dragging) return;
    e.preventDefault();
    var p = pointerPos(e);
    offsetX += p.x - lastX;
    offsetY += p.y - lastY;
    lastX = p.x; lastY = p.y;
    clampOffsets();
    draw();
  }
  function onUp() { dragging = false; }
  var wrap = overlay.querySelector(".sc-crop-canvas-wrap");
  wrap.addEventListener("mousedown", onDown);
  wrap.addEventListener("touchstart", onDown, { passive: true });
  window.addEventListener("mousemove", onMove);
  window.addEventListener("touchmove", onMove, { passive: false });
  window.addEventListener("mouseup", onUp);
  window.addEventListener("touchend", onUp);

  function cleanup() {
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("touchmove", onMove);
    window.removeEventListener("mouseup", onUp);
    window.removeEventListener("touchend", onUp);
    overlay.remove();
  }

  overlay.querySelector(".sc-crop-cancel").addEventListener("click", function () {
    input.value = "";
    cleanup();
  });
  overlay.querySelector(".sc-crop-skip").addEventListener("click", function () {
    // leave input.files untouched - the originally-picked file uploads as-is
    cleanup();
  });
  overlay.querySelector(".sc-crop-confirm").addEventListener("click", function () {
    var out = document.createElement("canvas");
    out.width = outSize; out.height = outSize;
    var octx = out.getContext("2d");
    var ratio = outSize / boxSize;
    octx.drawImage(img, offsetX * ratio, offsetY * ratio, img.width * scale * ratio, img.height * scale * ratio);
    out.toBlob(function (blob) {
      if (blob && window.DataTransfer) {
        try {
          var dt = new DataTransfer();
          var origName = (input.files && input.files[0] && input.files[0].name) || "logo.png";
          dt.items.add(new File([blob], origName.replace(/\.[^.]+$/, "") + "-cropped.png", { type: "image/png" }));
          input.files = dt.files;
        } catch (err) { /* unsupported - original file stays as picked */ }
      }
      cleanup();
    }, "image/png");
  });
}
document.addEventListener("DOMContentLoaded", scSetupLogoCropper);

// "אין לך לוגו? ליצור אחד ב-AI" (יצירת לוגו אוטומטית - AI חיצוני + נפילה למונוגרם מקומי)
// הוסרה 2026-08-27 לפי בקשה מפורשת - חזרה לפשוט להעלות תמונת לוגו רגילה (ר' data-sc-crop
// למעלה, שעדיין עובד בדיוק כמו קודם לחיתוך לוגו שהיא כן מעלה בעצמה).

// ---- Inspiration-story minimum-answers live counter ----
// Both the /join and freelancer-dashboard story forms mark their question textareas with
// data-sc-story-q="1" and give themselves one data-sc-story-count-note element - this walks every
// form on the page that has those, and keeps a friendly running count so she knows how many more
// she needs before the minimum (server-side enforcement is the real gate; this is just UX).
function scSetupStoryMinCount() {
  var STORY_MIN = 3;
  document.querySelectorAll("form").forEach(function (form) {
    var questions = form.querySelectorAll("[data-sc-story-q]");
    if (!questions.length) return;
    var note = form.querySelector("[data-sc-story-count-note]");
    if (!note) return;
    var min = Math.min(STORY_MIN, questions.length);
    function update() {
      var filled = 0;
      questions.forEach(function (t) { if (t.value.trim()) filled++; });
      if (filled === 0) {
        note.textContent = "";
        note.style.color = "";
      } else if (filled < min) {
        note.textContent = "ענית על " + filled + " מתוך " + questions.length + " שאלות - צריך לענות על לפחות " + min + " כדי לשלוח.";
        note.style.color = "var(--danger)";
      } else {
        note.textContent = "ענית על " + filled + " מתוך " + questions.length + " שאלות - אפשר לשלוח! 🌸";
        note.style.color = "";
      }
    }
    questions.forEach(function (t) { t.addEventListener("input", update); });
    update();
  });
}
document.addEventListener("DOMContentLoaded", scSetupStoryMinCount);

// ---- "Show password" toggle, applied automatically to every password field on the site ----
// A single generic function instead of editing each of the 7 password forms individually
// (join/login/reset-password/signup/admin change-email/freelancer-dashboard change-password) -
// it runs once on load and wraps whatever password inputs happen to be on the current page.
function scSetupPasswordToggles() {
  document.querySelectorAll('input[type="password"]').forEach(function (input) {
    if (input.dataset.scPwWrapped) return;
    input.dataset.scPwWrapped = "1";
    var wrap = document.createElement("span");
    wrap.className = "sc-pw-wrap";
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);
    input.style.paddingInlineEnd = "38px";
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "sc-pw-toggle";
    btn.setAttribute("aria-label", "הצג סיסמה");
    btn.textContent = "👁️";
    btn.addEventListener("click", function () {
      var nowShowing = input.type === "password";
      input.type = nowShowing ? "text" : "password";
      btn.textContent = nowShowing ? "🙈" : "👁️";
      btn.setAttribute("aria-label", nowShowing ? "הסתר סיסמה" : "הצג סיסמה");
    });
    wrap.appendChild(btn);
  });
}
document.addEventListener("DOMContentLoaded", scSetupPasswordToggles);

// ---- Draft autosave - nothing typed into a text field/textarea anywhere on the site is lost
// if she navigates away, closes the tab, or the page reloads by accident. Sparked by losing a
// half-written "story", but applied generally to every typed field per explicit request. Every
// keystroke is mirrored into localStorage and restored automatically next time the exact same
// form loads (only into fields that are still empty, so it never overwrites a value the server
// itself filled in - e.g. an edit form's existing data, or a retry-after-error prefill).
// Deliberately excluded: password fields (never cache a password client-side) and file inputs
// (browsers don't allow restoring those anyway) - both keep needing to be retyped/reattached as
// before. A field's saved draft is cleared the moment its form is actually submitted, so a
// successful submission doesn't leave stale text sitting around to reappear later.
function scSetupFormAutosave() {
  var STORAGE_PREFIX = "scDraft::";
  function draftKey(field) {
    var form = field.closest("form");
    var formKey = form ? (form.getAttribute("action") || form.id || "") : "";
    return STORAGE_PREFIX + location.pathname + "::" + formKey + "::" + (field.name || field.id);
  }
  var fields = document.querySelectorAll(
    'textarea, input[type="text"], input[type="email"], input[type="tel"], input[type="url"], input[type="number"], input:not([type])'
  );
  fields.forEach(function (field) {
    if (field.hasAttribute("readonly") || field.hasAttribute("data-no-draft") || (!field.name && !field.id)) return;
    var key = draftKey(field);
    if (!field.value) {
      var saved = localStorage.getItem(key);
      if (saved !== null) field.value = saved;
    }
    field.addEventListener("input", function () {
      if (field.value) localStorage.setItem(key, field.value);
      else localStorage.removeItem(key);
    });
  });
  document.querySelectorAll("form").forEach(function (form) {
    form.addEventListener("submit", function () {
      Array.prototype.forEach.call(form.querySelectorAll("textarea, input"), function (field) {
        if (field.name || field.id) localStorage.removeItem(draftKey(field));
      });
    });
  });
}
document.addEventListener("DOMContentLoaded", scSetupFormAutosave);

// שחזור מיקום הגלילה בכל האתר: כשטופס נשלח (סימון, שמירה, מחיקה, סינון וכו') והעמוד נטען מחדש
// על אותה כתובת - חוזרים בדיוק לאותו מקום בעמוד ולא לראש העמוד. נשמר רק לשליחת טופס, תקף ל-30
// שניות, פעם אחת, ולא כשיש עוגן (#) בכתובת.
(function () {
  var KEY = "scFormScroll";
  function save() {
    try {
      sessionStorage.setItem(KEY, JSON.stringify({ p: location.pathname, y: window.scrollY || window.pageYOffset || 0, t: Date.now() }));
    } catch (err) {}
  }
  document.addEventListener("submit", function (e) {
    if (!e.target || e.target.tagName !== "FORM" || e.defaultPrevented) return;
    save();
  });
  try {
    var origSubmit = HTMLFormElement.prototype.submit;
    HTMLFormElement.prototype.submit = function () { save(); return origSubmit.apply(this, arguments); };
  } catch (err) {}
  try {
    var raw = sessionStorage.getItem(KEY);
    if (raw) {
      sessionStorage.removeItem(KEY);
      var s = JSON.parse(raw);
      if (s && s.p === location.pathname && !location.hash && Date.now() - s.t < 30000 && s.y > 0) {
        // כשיש הודעת שגיאה בעמוד - היא קודמת: לא מחזירים את הגלילה למטה (שם ההודעה נשארת מחוץ למסך
        // והטופס נראה כאילו "לא קרה כלום"), אלא נותנים להודעה להיגלל למרכז המסך.
        var restore = function () { if (document.querySelector(".flash-err, .sc-notice-top")) return; window.scrollTo(0, s.y); };
        restore();
        document.addEventListener("DOMContentLoaded", restore);
        window.addEventListener("load", restore);
        setTimeout(restore, 150);
        setTimeout(restore, 500);
      }
    }
  } catch (err) {}
})();

// הגנה מפני שליחה כפולה של כל טופס POST (לחיצה כפולה/לחיצה חוזרת כשהשרת איטי): אחרי השליחה הראשונה
// הטופס "נעול" והכפתור מושבת, ושליחה נוספת של אותו טופס נחסמת. נפתח מחדש אחרי 20 שניות (למקרה של
// תקלת רשת) או כשחוזרים לעמוד עם "חזרה" בדפדפן. טפסים ש-confirm/ולידציה כבר עצרו לא נעולים.
(function () {
  function unlock(form) {
    form.removeAttribute("data-sc-sending");
    Array.prototype.forEach.call(form.querySelectorAll('button[type="submit"], input[type="submit"], button:not([type])'), function (b) { b.disabled = false; });
  }
  document.addEventListener("submit", function (e) {
    var form = e.target;
    if (!form || form.tagName !== "FORM" || e.defaultPrevented) return;
    if ((form.getAttribute("method") || "get").toLowerCase() !== "post") return;
    if (form.getAttribute("data-sc-sending")) { e.preventDefault(); return; }
    form.setAttribute("data-sc-sending", "1");
    setTimeout(function () {
      Array.prototype.forEach.call(form.querySelectorAll('button[type="submit"], input[type="submit"], button:not([type])'), function (b) { b.disabled = true; });
    }, 0);
    setTimeout(function () { unlock(form); }, 20000);
  });
  window.addEventListener("pageshow", function (e) {
    if (e.persisted) Array.prototype.forEach.call(document.querySelectorAll("form[data-sc-sending]"), unlock);
  });
})();


// (update158) מובייל: (1) הודעה ברורה כשחסר שדה חובה (במקום שהלחיצה על "הרשמה" "לא עושה כלום"), כולל פתיחת
// אזור מקופל שהשדה נמצא בו; (2) חיווי "שולחת..." בזמן השליחה; (3) הקטנת תמונות גדולות מהטלפון לפני העלאה
// (תמונה של 5-12MB מהנייד כבר לא נחסמת ולא תוקעת את השליחה ברשת סלולרית).
(function () {
  var toast = null;
  function showToast(msg, ms) {
    if (!toast) {
      toast = document.createElement("div");
      toast.id = "scInvalidToast";
      toast.setAttribute("role", "alert");
      toast.style.cssText = "position:fixed;top:64px;right:12px;left:12px;z-index:99999;background:#b3263e;color:#fff;padding:12px 14px;border-radius:12px;font-weight:700;font-size:15px;text-align:center;box-shadow:0 6px 20px rgba(0,0,0,.25);display:none;";
      document.body.appendChild(toast);
    }
    toast.textContent = msg;
    toast.style.display = "block";
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { toast.style.display = "none"; }, ms || 7000);
  }
  function labelOf(el) {
    var lab = el.closest ? el.closest("label") : null;
    var txt = "";
    if (lab) {
      var clone = lab.cloneNode(true);
      Array.prototype.forEach.call(clone.querySelectorAll("input,select,textarea,button,script,style"), function (n) { n.remove(); });
      txt = (clone.textContent || "").replace(/\s+/g, " ").trim();
    }
    if (!txt) txt = el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.name || "";
    return txt.length > 60 ? txt.slice(0, 57) + "..." : txt;
  }
  var invalidBusy = false;
  document.addEventListener("invalid", function (e) {
    var el = e.target;
    if (!el || invalidBusy) return;
    invalidBusy = true;
    setTimeout(function () { invalidBusy = false; }, 100);
    var dt = el.closest ? el.closest("details") : null;
    while (dt) { dt.open = true; dt = dt.parentElement ? dt.parentElement.closest("details") : null; }
    try { el.scrollIntoView({ block: "center", behavior: "smooth" }); } catch (err) {}
    var oldOutline = el.style.outline;
    el.style.outline = "3px solid #b3263e";
    setTimeout(function () { el.style.outline = oldOutline; }, 5000);
    showToast("רגע, חסר משהו קטן 💛 " + labelOf(el));
  }, true);

  // חיווי שליחה
  document.addEventListener("submit", function (e) {
    var form = e.target;
    if (!form || form.tagName !== "FORM" || e.defaultPrevented) return;
    if ((form.getAttribute("method") || "get").toLowerCase() !== "post") return;
    var btn = e.submitter || form.querySelector('button[type="submit"], input[type="submit"], button:not([type])');
    var hasFiles = Array.prototype.some.call(form.querySelectorAll('input[type="file"]'), function (i) { return i.files && i.files.length; });
    if (btn && !btn.getAttribute("data-sc-orig")) {
      var isInput = btn.tagName === "INPUT";
      var orig = isInput ? btn.value : btn.textContent;
      btn.setAttribute("data-sc-orig", "1");
      setTimeout(function () { if (isInput) btn.value = "⏳ שולחת..."; else btn.textContent = "⏳ שולחת..."; }, 10);
      setTimeout(function () { if (isInput) btn.value = orig; else btn.textContent = orig; btn.removeAttribute("data-sc-orig"); }, 20000);
    }
    if (hasFiles) showToast("שולחת... 💛 עם תמונות זה יכול לקחת עד דקה, נא לא לסגור את העמוד", 20000);
  });

  // הקטנת תמונות JPEG גדולות לפני העלאה
  var MAXD = 1600, MINBYTES = 900 * 1024;
  function shrinkFile(file) {
    if (file.type !== "image/jpeg" || file.size < MINBYTES) return Promise.resolve(file);
    return new Promise(function (resolve) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        try {
          var w = img.naturalWidth, h = img.naturalHeight;
          var sc = Math.min(1, MAXD / Math.max(w, h));
          if (sc === 1 && file.size < 2 * 1024 * 1024) { URL.revokeObjectURL(url); return resolve(file); }
          var c = document.createElement("canvas");
          c.width = Math.round(w * sc); c.height = Math.round(h * sc);
          c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
          c.toBlob(function (b) {
            URL.revokeObjectURL(url);
            if (!b || b.size >= file.size) return resolve(file);
            var dot = file.name.lastIndexOf(".");
            var base = dot > 0 ? file.name.slice(0, dot) : file.name;
            try { resolve(new File([b], base + ".jpg", { type: "image/jpeg" })); } catch (err) { resolve(file); }
          }, "image/jpeg", 0.85);
        } catch (err) { URL.revokeObjectURL(url); resolve(file); }
      };
      img.onerror = function () { URL.revokeObjectURL(url); resolve(file); };
      img.src = url;
    });
  }
  document.addEventListener("change", function (e) {
    var inp = e.target;
    if (!inp || inp.type !== "file" || !inp.files || !inp.files.length) return;
    if (inp.hasAttribute("data-sc-crop") || typeof DataTransfer === "undefined" || typeof File === "undefined") return;
    var files = Array.prototype.slice.call(inp.files);
    if (!files.some(function (f) { return f.type === "image/jpeg" && f.size >= MINBYTES; })) return;
    inp.setAttribute("data-sc-busy", "1");
    Promise.all(files.map(shrinkFile)).then(function (out) {
      try {
        var dt = new DataTransfer();
        out.forEach(function (f) { dt.items.add(f); });
        inp.files = dt.files;
      } catch (err) {}
      inp.removeAttribute("data-sc-busy");
      var f = inp.form;
      if (f && f._scPending && !f.querySelector("[data-sc-busy]")) {
        f._scPending = false;
        setTimeout(function () { try { f.requestSubmit(); } catch (err) { f.submit(); } }, 0);
      }
    });
  }, true);
  document.addEventListener("submit", function (e) {
    var f = e.target;
    if (f && f.tagName === "FORM" && f.querySelector("[data-sc-busy]")) {
      e.preventDefault();
      f._scPending = true;
      showToast("מכינה את התמונות 💛 הטופס יישלח אוטומטית עוד רגע", 6000);
    }
  }, true);
})();

// Reveals the real deal text on a grid card's fixed "🎁 הטבת SheCan" badge - on hover/focus
// for desktop, on tap for mobile (which has no hover). Uses one shared tooltip element
// positioned with position:fixed and JS-computed coordinates instead of a CSS-only tooltip,
// specifically because .card has overflow:hidden (needed to round the photo's corners) which
// would clip a CSS-positioned tooltip that pokes outside the card's own box. A click handler
// on the badge calls preventDefault/stopPropagation so tapping it never also triggers the
// enclosing <a class="card"> card link's navigation.
function scSetupDealBadges() {
  var badges = document.querySelectorAll(".card-deal-badge");
  if (!badges.length) return;
  var tip = document.getElementById("scDealTooltip");
  if (!tip) {
    tip = document.createElement("div");
    tip.id = "scDealTooltip";
    document.body.appendChild(tip);
  }
  var openFor = null;
  function showTip(badge) {
    var text = badge.getAttribute("data-deal") || "";
    if (!text) return;
    tip.textContent = text;
    tip.style.display = "block";
    var r = badge.getBoundingClientRect();
    var top = r.top - tip.offsetHeight - 8;
    if (top < 4) top = r.bottom + 8;
    var left = r.left + r.width / 2 - tip.offsetWidth / 2;
    if (left < 4) left = 4;
    if (left + tip.offsetWidth > window.innerWidth - 4) left = window.innerWidth - 4 - tip.offsetWidth;
    tip.style.top = top + "px";
    tip.style.left = left + "px";
  }
  function hideTip() {
    tip.style.display = "none";
    openFor = null;
  }
  badges.forEach(function (badge) {
    badge.addEventListener("mouseenter", function () { showTip(badge); });
    badge.addEventListener("mouseleave", hideTip);
    badge.addEventListener("focus", function () { showTip(badge); });
    badge.addEventListener("blur", hideTip);
    badge.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      if (openFor === badge) { hideTip(); }
      else { showTip(badge); openFor = badge; }
    });
  });
  document.addEventListener("click", function (e) {
    if (!e.target.closest || !e.target.closest(".card-deal-badge")) hideTip();
  });
}
document.addEventListener("DOMContentLoaded", scSetupDealBadges);

// ---- Installable app (PWA): register the service worker on every page so the site becomes
// installable and can receive push messages even when no tab is open. ----
if (!${JSON.stringify(NF)} && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(function(){});
}

// ---- Push notifications: subscribe this browser/device, tell the server about it. ----
function scUrlBase64ToUint8Array(base64String) {
  var padding = "=".repeat((4 - base64String.length % 4) % 4);
  var base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  var rawData = atob(base64);
  var outputArray = new Uint8Array(rawData.length);
  for (var i = 0; i < rawData.length; ++i) outputArray[i] = rawData.charCodeAt(i);
  return outputArray;
}
function scEnablePush(){
  if (!SC_LOGGED_IN || !SC_VAPID_PUBLIC_KEY || !("serviceWorker" in navigator) || !("PushManager" in window)) return;
  Notification.requestPermission().then(function(permission){
    if (permission !== "granted") return;
    navigator.serviceWorker.ready.then(function(reg){
      return reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: scUrlBase64ToUint8Array(SC_VAPID_PUBLIC_KEY),
      });
    }).then(function(sub){
      return fetch("/push/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "subscription=" + encodeURIComponent(JSON.stringify(sub)),
      });
    }).catch(function(){});
  });
}
// There's no standing "enable notifications" button in the nav anymore - instead, she opts in
// with a checkbox at signup/join time (stored on her record as wantsPushNotifications), and
// the very first time she's logged in afterward with that preference set, this quietly runs
// the actual browser subscribe flow once (if this browser doesn't already have a subscription)
// so it stays in sync with what she asked for without needing a button to click.
if (SC_LOGGED_IN && SC_WANTS_PUSH && "serviceWorker" in navigator && "PushManager" in window) {
  navigator.serviceWorker.ready.then(function(reg){
    return reg.pushManager.getSubscription();
  }).then(function(sub){ if (!sub) scEnablePush(); }).catch(function(){});
}

// Both bottom-fixed banners (install-app hint + cookie consent) can in principle want to show
// at the same time (e.g. a first-time iOS visitor sees both) - since they're both position:
// fixed;bottom:0, they'd otherwise render stacked directly on top of each other rather than one
// above the other. This keeps every element carrying the shared class stacked in DOM order
// (earlier elements sit lower, closer to the real bottom of the screen) - called after any of
// them is added or removed.
function scRestackBottomBanners(){
  var banners = Array.prototype.slice.call(document.querySelectorAll(".sc-bottom-banner"));
  var offset = 0;
  var bn = document.getElementById("scBottomNav");
  if (bn && bn.offsetHeight && getComputedStyle(bn).display !== "none") offset = bn.offsetHeight;
  banners.forEach(function(el){
    el.style.bottom = offset + "px";
    offset += el.offsetHeight;
  });
}

// ---- "Add to home screen" prompt (phones only) ----
// מופיע פעם בכל 3 כניסות לאתר מהטלפון (כניסה = ביקור חדש בדפדפן, לא מעבר בין דפים), עם מדריך מותאם
// לאייפון או לאנדרואיד. אם היא לחצה על כפתור ההתקנה/"הוספתי" - לא מציגים לה שוב לעולם.
// סגירה ב-X או "אולי אחר כך" לא נחשבת ללחיצה - ההודעה תחזור בכניסה השלישית הבאה.
(function(){
  try {
    if (!document.querySelector('link[rel="manifest"]')) return; // נטפרי/הטמעה - בלי אפליקציה
    var DONE_KEY = "scAppPromptDone", COUNT_KEY = "scAppPromptVisits";
    var ua = navigator.userAgent || "";
    var isIos = /iphone|ipod|ipad/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    var isAndroid = /android/i.test(ua);
    if (!isIos && !isAndroid) return;
    var standalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
    if (standalone) { try { localStorage.setItem(DONE_KEY, "1"); } catch(e){} return; }
    if (localStorage.getItem(DONE_KEY)) return;

    var deferredPrompt = null;
    window.addEventListener("beforeinstallprompt", function(e){ e.preventDefault(); deferredPrompt = e; });
    window.addEventListener("appinstalled", function(){ try { localStorage.setItem(DONE_KEY, "1"); } catch(e){} var el = document.getElementById("scA2hs"); if (el) el.remove(); });

    // ספירת כניסות: פעם אחת לכל ביקור (sessionStorage), לא בכל מעבר בין דפים.
    var n = Number(localStorage.getItem(COUNT_KEY) || 0);
    if (!sessionStorage.getItem("scAppPromptCounted")) {
      n += 1;
      localStorage.setItem(COUNT_KEY, String(n));
      sessionStorage.setItem("scAppPromptCounted", "1");
    }
    if (n < 3 || n % 3 !== 0) return;
    if (sessionStorage.getItem("scAppPromptSeen")) return;

    var css = document.createElement("style");
    css.textContent =
      "#scA2hs{position:fixed;left:10px;right:10px;bottom:calc(12px + env(safe-area-inset-bottom,0px));z-index:2147483000;background:#fff;color:#4A3A34;border-radius:20px;box-shadow:0 10px 40px rgba(60,35,28,.32),0 0 0 1px rgba(124,94,84,.12);padding:16px 16px 14px;max-width:460px;margin:0 auto;direction:rtl;text-align:right;font-family:inherit;animation:scA2hsUp .35s ease-out;}" +
      "@keyframes scA2hsUp{from{transform:translateY(30px);opacity:0}to{transform:none;opacity:1}}" +
      "#scA2hs h3{margin:0 0 4px;font-size:18px;font-weight:800;color:#7C5E54;padding-inline-end:30px;line-height:1.25;}" +
      "#scA2hs .sc-a2-sub{margin:0 0 10px;font-size:14px;line-height:1.5;color:#6D5D56;}" +
      "#scA2hs ol{margin:0 0 12px;padding:0;list-style:none;display:flex;flex-direction:column;gap:8px;counter-reset:s;}" +
      "#scA2hs li{counter-increment:s;display:flex;align-items:center;gap:10px;font-size:15px;line-height:1.4;background:#FAF4F0;border-radius:12px;padding:8px 10px;}" +
      "#scA2hs li::before{content:counter(s);flex:none;width:24px;height:24px;border-radius:50%;background:#7C5E54;color:#fff;font-weight:800;font-size:13px;display:flex;align-items:center;justify-content:center;}" +
      "#scA2hs li b{color:#7C5E54;}" +
      "#scA2hs .sc-a2-ico{display:inline-flex;vertical-align:middle;margin:0 2px;color:#2F7BF6;}" +
      "#scA2hs .sc-a2-btns{display:flex;gap:8px;align-items:center;}" +
      "#scA2hs .sc-a2-main{flex:1;border:0;border-radius:999px;background:#7C5E54;color:#fff;font:inherit;font-weight:800;font-size:16px;padding:12px 16px;cursor:pointer;}" +
      "#scA2hs .sc-a2-later{border:0;background:none;color:#7C5E54;font:inherit;font-weight:700;font-size:14px;padding:10px 8px;cursor:pointer;text-decoration:underline;}" +
      "#scA2hs .sc-a2-x{position:absolute;top:10px;inset-inline-end:10px;width:32px;height:32px;border:0;border-radius:50%;background:#F3E9E4;color:#7C5E54;font-size:16px;line-height:1;cursor:pointer;}" +
      "#scA2hs .sc-a2-arrow{text-align:center;font-size:26px;line-height:1;margin-top:6px;color:#7C5E54;animation:scA2hsBob 1.1s ease-in-out infinite;}" +
      "@keyframes scA2hsBob{0%,100%{transform:translateY(0)}50%{transform:translateY(6px)}}" +
      "@media (prefers-reduced-motion:reduce){#scA2hs,#scA2hs .sc-a2-arrow{animation:none}}";
    document.head.appendChild(css);

    var shareIcon = '<svg class="sc-a2-ico" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3"/><path d="M8 7l4-4 4 4"/><path d="M6 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1"/></svg>';
    var dotsIcon = '<span class="sc-a2-ico" style="color:#4A3A34;font-weight:900;font-size:20px;">&#8942;</span>';

    function build(){
      var el = document.createElement("div");
      el.id = "scA2hs";
      el.setAttribute("role", "dialog");
      el.setAttribute("aria-label", "הוספת SheCan למסך הבית");
      var head = '<button type="button" class="sc-a2-x" data-a2-later aria-label="סגירה">&#10005;</button>' +
        '<h3>💗 SheCan כאפליקציה על הטלפון</h3>';
      var body;
      if (isIos) {
        var other = /crios|fxios|edgios|opios/i.test(ua);
        body = '<p class="sc-a2-sub">' + (other ? 'פתחי את האתר ב<b>ספארי</b> (או לחצי על כפתור השיתוף בדפדפן שלך) ו' : '') + 'הוסיפי אותו למסך הבית ב-3 לחיצות, והוא ייפתח מיד כמו אפליקציה:</p>' +
          '<ol><li>לחצי על כפתור השיתוף ' + shareIcon + ' <span>' + (other ? 'ליד שורת הכתובת' : 'בתחתית המסך') + '</span></li>' +
          '<li>גללי למטה ובחרי <b>"הוספה למסך הבית"</b></li>' +
          '<li>לחצי <b>"הוספה"</b> למעלה</li></ol>' +
          '<div class="sc-a2-btns"><button type="button" class="sc-a2-main" data-a2-done>הוספתי, תודה</button><button type="button" class="sc-a2-later" data-a2-later>אולי אחר כך</button></div>' +
          (other ? '' : '<div class="sc-a2-arrow" aria-hidden="true">&#11015;</div>');
      } else if (deferredPrompt) {
        body = '<p class="sc-a2-sub">התקנה בלחיצה אחת, והאתר ייפתח מהמסך הבית כמו אפליקציה, בלי שורת כתובת.</p>' +
          '<div class="sc-a2-btns"><button type="button" class="sc-a2-main" data-a2-install>התקנה</button><button type="button" class="sc-a2-later" data-a2-later>אולי אחר כך</button></div>';
      } else {
        body = '<p class="sc-a2-sub">הוסיפי את האתר למסך הבית ב-3 לחיצות, והוא ייפתח כמו אפליקציה:</p>' +
          '<ol><li>לחצי על התפריט ' + dotsIcon + ' בפינה של הדפדפן</li>' +
          '<li>בחרי <b>"התקנת אפליקציה"</b> או <b>"הוספה למסך הבית"</b></li>' +
          '<li>אשרי ב<b>"התקנה"</b></li></ol>' +
          '<div class="sc-a2-btns"><button type="button" class="sc-a2-main" data-a2-done>הוספתי, תודה</button><button type="button" class="sc-a2-later" data-a2-later>אולי אחר כך</button></div>';
      }
      el.innerHTML = head + body;
      function finish(permanent){
        if (permanent) { try { localStorage.setItem(DONE_KEY, "1"); } catch(e){} }
        el.remove();
      }
      el.querySelectorAll("[data-a2-later]").forEach(function(b){ b.addEventListener("click", function(){ finish(false); }); });
      var done = el.querySelector("[data-a2-done]");
      if (done) done.addEventListener("click", function(){ finish(true); });
      var inst = el.querySelector("[data-a2-install]");
      if (inst) inst.addEventListener("click", function(){
        try { localStorage.setItem(DONE_KEY, "1"); } catch(e){}
        if (deferredPrompt) { deferredPrompt.prompt(); deferredPrompt.userChoice.finally(function(){ deferredPrompt = null; }); }
        el.remove();
      });
      document.body.appendChild(el);
      var bn = document.getElementById("scBottomNav");
      if (bn && bn.offsetHeight && getComputedStyle(bn).display !== "none") el.style.bottom = "calc(" + (bn.offsetHeight + 12) + "px + env(safe-area-inset-bottom,0px))";
    }

    var tries = 0;
    function tryShow(){
      if (document.getElementById("scA2hs")) return;
      // לא מציגים מעל הודעת העוגיות - ממתינים שהיא תיסגר.
      if (document.getElementById("scCookieBanner") && tries++ < 40) { setTimeout(tryShow, 2000); return; }
      sessionStorage.setItem("scAppPromptSeen", "1");
      build();
    }
    window.addEventListener("load", function(){ setTimeout(tryShow, 3000); });
  } catch (e) {}
})();

// ---- Cookie consent banner ----
// This site only ever sets the one strictly-necessary session cookie (used to keep you logged
// in) - there are no analytics/advertising/tracking cookies to actually switch on or off. The
// banner still lets you choose, and remembers your choice in this browser via localStorage; it
// doesn't need to be re-shown on every page once you've picked.
(function(){
  var KEY = "scCookieConsent";
  if (localStorage.getItem(KEY)) return;
  var el = document.createElement("div");
  el.id = "scCookieBanner";
  el.className = "sc-bottom-banner";
  el.setAttribute("role", "region");
  el.setAttribute("aria-label", "הודעת עוגיות");
  el.innerHTML =
    '<span class="sc-ck-long">🍪 אנחנו משתמשים בעוגיות חיוניות בלבד (כמו שמירת ההתחברות שלך) - אין אצלנו עוגיות מעקב או פרסום. אפשר לקרוא עוד ב<a href="/privacy">מדיניות הפרטיות</a>.</span>' +
    '<span class="sc-ck-short">🍪 עוגיות חיוניות בלבד · <a href="/privacy">פרטים</a></span>' +
    '<button type="button" data-sc-cookie-choice="accepted" class="btn-arena" style="padding:6px 16px;">מאשרת</button>' +
    '<button type="button" data-sc-cookie-choice="declined" style="background:none;border:1.5px solid #fff;color:#fff;border-radius:20px;padding:5px 14px;">רק החיוני</button>';
  document.body.appendChild(el);
  if (typeof scRestackBottomBanners === "function") scRestackBottomBanners();
  el.querySelectorAll("[data-sc-cookie-choice]").forEach(function(btn){
    btn.addEventListener("click", function(){
      localStorage.setItem(KEY, btn.getAttribute("data-sc-cookie-choice"));
      el.remove();
      if (typeof scRestackBottomBanners === "function") scRestackBottomBanners();
    });
  });
})();
function scCategoryIcon(name){ return SC_CATEGORY_ICONS[name] || "✨"; }
// emptyLabel (optional) overrides the placeholder/no-selection option's text when there ARE
// subcategories to choose from - e.g. search filters want "כל תת-התחומים" (any subcategory
// matches) instead of the profile-editing forms' "ללא תת-תחום" (she genuinely has none),
// since blank means something different in each context. Defaults to the original wording so
// every existing call site is unaffected.
function scUpdateSubcats(catSelect, subSelect, currentValue, emptyLabel){
  if (!subSelect) return;
  var subs = SC_SUBCATS[catSelect.value] || [];
  subSelect.innerHTML = "";
  var optNone = document.createElement("option");
  optNone.value = "";
  optNone.textContent = subs.length ? (emptyLabel || "ללא תת-תחום (לא חובה)") : "אין תת-תחומים לתחום הזה";
  subSelect.appendChild(optNone);
  subs.forEach(function(s){
    var opt = document.createElement("option");
    opt.value = s.id;
    opt.textContent = s.name;
    if (s.id === currentValue) opt.selected = true;
    subSelect.appendChild(opt);
  });
  // אין יותר אופציית "אחר" בתפריט תת-התחום עצמו (הוסרה 2026-08-27, לפי בקשה מפורשת) - היא
  // הייתה יוצרת תת-תחום חדש חי מיד, ועכשיו הדרך היחידה להציע תת-תחום חדש היא שדה טקסט נפרד
  // "המלצה על תת-תחום" שממתין לאישור מנהלת (ר' subcategorySuggestion ב-server.js).
}
// Multi-subcategory checkbox list (נוסף 2026-08-27, לפי בקשה מפורשת) - מקבילה ל-scUpdateSubcats
// למעלה, אבל בונה תיבות סימון (אפשר לסמן כמה) במקום <option> יחיד בתוך <select>, לתוך מכל
// (div) עם boxId נתון. currentValues (אופציונלי, מערך) מסמן אילו תתי-תחומים כבר מסומנים -
// בשימוש רק בטעינת עמוד ראשונית עם נתונים קיימים; שינוי ידני של רשימת התחום תמיד מתחיל נקי.
// לא נוגעת ב-scUpdateSubcats עצמה - היא עדיין משמשת טפסים אחרים שנשארים בחירה יחידה (שאלה
// בזירה, בקשות שירות), וזה חייב להישאר ככה כדי לא לשבור אותם.
function scUpdateSubcatCheckboxes(catSelect, boxId, currentValues){
  var box = document.getElementById(boxId);
  if (!box) return;
  box.innerHTML = "";
  if (!catSelect.value || catSelect.value === "__other__") {
    var msg = document.createElement("p");
    msg.className = "muted";
    msg.style.margin = "0";
    msg.style.fontSize = "13px";
    msg.textContent = "בחרי קודם תחום למעלה";
    box.appendChild(msg);
    return;
  }
  var subs = SC_SUBCATS[catSelect.value] || [];
  if (!subs.length) {
    var none = document.createElement("p");
    none.className = "muted";
    none.style.margin = "0";
    none.style.fontSize = "13px";
    none.textContent = "אין תת-תחומים לתחום הזה כרגע";
    box.appendChild(none);
    return;
  }
  var currentSet = {};
  (currentValues || []).forEach(function(v){ currentSet[v] = true; });
  subs.forEach(function(s){
    var label = document.createElement("label");
    label.style.display = "flex";
    label.style.alignItems = "center";
    label.style.gap = "8px";
    label.style.fontWeight = "500";
    label.style.margin = "4px 0";
    var cb = document.createElement("input");
    cb.type = "checkbox";
    cb.name = "subcategoryId";
    cb.value = s.id;
    cb.style.width = "auto";
    if (currentSet[s.id]) cb.checked = true;
    label.appendChild(cb);
    label.appendChild(document.createTextNode(" " + s.name));
    box.appendChild(label);
  });
}
function scToggleOtherSubcategory(select, boxId){
  var box = document.getElementById(boxId);
  if (box) box.style.display = (select.value === "__other__") ? "" : "none";
}
var scLightboxImages = [];
var scLightboxIndex = 0;
function scOpenLightbox(src, allSrcs){
  if (!src) return;
  var overlay = document.getElementById("scLightbox");
  var img = document.getElementById("scLightboxImg");
  if (!overlay || !img) return;
  scLightboxImages = allSrcs && allSrcs.length ? allSrcs : [src];
  scLightboxIndex = scLightboxImages.indexOf(src);
  if (scLightboxIndex < 0) scLightboxIndex = 0;
  img.src = src;
  overlay.style.display = "flex";
  var showNav = scLightboxImages.length > 1;
  var prevBtn = document.getElementById("scLightboxPrev");
  var nextBtn = document.getElementById("scLightboxNext");
  if (prevBtn) prevBtn.style.display = showNav ? "flex" : "none";
  if (nextBtn) nextBtn.style.display = showNav ? "flex" : "none";
}
function scLightboxStep(evt, dir){
  if (evt) evt.stopPropagation();
  if (!scLightboxImages.length) return;
  scLightboxIndex = (scLightboxIndex + dir + scLightboxImages.length) % scLightboxImages.length;
  var img = document.getElementById("scLightboxImg");
  if (img) img.src = scLightboxImages[scLightboxIndex];
}
var scExtraListingCount = 0;
function scAddExtraListing(){
  var box = document.getElementById("scExtraListing" + scExtraListingCount);
  if (!box) return;
  box.style.display = "";
  // The deal-text field for an extra listing is only actually required once she's chosen to
  // fill in that listing - marking it required in the server-rendered HTML unconditionally
  // used to break submission of the WHOLE join form, even for people who never open an extra
  // listing panel at all: a required field inside a display:none box is invisible, so Chrome
  // can't show its validation bubble and silently blocks the submit instead (logged only as an
  // easy-to-miss console warning, "is not focusable" - not shown to the person filling the
  // form). Setting it required here, only once the panel is actually visible, keeps the real
  // validation intact without ever silently blocking signup for anyone who leaves it collapsed.
  var dealField = box.querySelector("textarea[name*='DealText']");
  if (dealField) dealField.required = true;
  // Same reasoning as the deal-text field above: "years in this field" is required, but only
  // once this specific extra-listing panel is actually visible.
  var yearsField = box.querySelector("select[name*='YearsInField']");
  if (yearsField) yearsField.required = true;
  scExtraListingCount++;
  if (scExtraListingCount >= 3) {
    var btn = document.getElementById("scAddExtraListingBtn");
    if (btn) btn.style.display = "none";
  }
}
function scToggleOtherCategory(select, boxId){
  var box = document.getElementById(boxId);
  if (box) box.style.display = (select.value === "__other__") ? "" : "none";
}
function scCloseLightbox(evt){
  if (evt && evt.target && evt.target.id !== "scLightbox") return;
  var overlay = document.getElementById("scLightbox");
  if (overlay) overlay.style.display = "none";
}
function scCopyProfileLink(){
  var input = document.getElementById("scProfileLink");
  if (!input) return;
  input.select();
  input.setSelectionRange(0, 99999);
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(input.value).catch(function(){ document.execCommand("copy"); });
  } else {
    document.execCommand("copy");
  }
}
function scCopyStoryLink(){
  var input = document.getElementById("scStoryLink");
  if (!input) return;
  input.select();
  input.setSelectionRange(0, 99999);
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(input.value).catch(function(){ document.execCommand("copy"); });
  } else {
    document.execCommand("copy");
  }
}
// Generic version of the copy-link buttons above, parameterized by input id - used by the
// referral-contest personal links (customer + freelancer) so both can share one function.
function scCopyLink(inputId){
  var input = document.getElementById(inputId);
  if (!input) return;
  input.select();
  input.setSelectionRange(0, 99999);
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(input.value).catch(function(){ document.execCommand("copy"); });
  } else {
    document.execCommand("copy");
  }
}
// "שיתוף קישור לחפץ" - כפתור על עמוד פריט ב"מאגרי קהילה" (מסירות/מכירת יד 2, ר' server.js),
// שקורא לפרטים (כותרת/קישור) מ-data attributes על הכפתור עצמו במקום מוזרקים ל-onclick כטקסט
// גולמי, כדי לא להסתבך עם מירכאות/תווים מיוחדים בכותרת הפריט. במובייל שתומך בזה נפתח תפריט
// השיתוף המובנה של המכשיר (כולל ווטסאפ ישירות); בלי תמיכה נופל להעתקת הקישור ללוח, עם
// אישור ויזואלי קצר על הכפתור עצמו; בלי אף אחד מהשניים (דפדפן ישן מאוד) נופל ל-prompt.
function scShareCommunityItem(btn){
  var title = btn.getAttribute("data-share-title") || "";
  var url = btn.getAttribute("data-share-url") || "";
  if (navigator.share) {
    navigator.share({ title: title, url: url }).catch(function(){});
    return;
  }
  var originalText = btn.textContent;
  function showCopied(){
    btn.textContent = "✓ הקישור הועתק!";
    setTimeout(function(){ btn.textContent = originalText; }, 2200);
  }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(url).then(showCopied).catch(function(){ window.prompt("העתיקי את הקישור:", url); });
  } else {
    window.prompt("העתיקי את הקישור:", url);
  }
}
// ---- סטטוסים 24 שעות (2026-09-02) - הצגה במסך מלא, מעבר בין עד 3 קבצים של אותה עצמאית, לב
// (מנוע מקומי ב-localStorage, בדיוק כמו scLikeWeeklyQuote), ושיתוף (מריץ מחדש את
// scShareCommunityItem הקיימת ממש למעלה - אין צורך בלוגיקת שיתוף נפרדת). ----
var scStatusItems = [];
var scStatusIndex = 0;
var scStatusFreelancerName = "";
var scStatusFreelancerId = "";

// מעקב "נצפה" (2026-09-03, לפי בקשה מפורשת - "כמו בווצאפ") - מקומי לדפדפן הזה בלבד
// (localStorage, בדיוק כמו הלייקים), לא נשמר בשרת. שומר סט של id-ים של פריטי סטטוס בודדים
// שכבר הוצגו במציג בפועל (לא רק "העיגול נלחץ" - כל פריט מסומן בנפרד ברגע שהוא באמת מוצג, ר'
// scRenderStatusViewer למטה) - כך שאם לעצמאית יש כמה קבצים, כל פלח בטבעת מתעדכן בנפרד לפי מה
// שכבר נצפה ומה שעדיין לא, בדיוק כמו הסטורי המחולק של WhatsApp.
function scGetViewedStatusIds(){
  try { return JSON.parse(localStorage.getItem("scStatusViewedIds") || "[]"); } catch (e) { return []; }
}
function scMarkStatusViewed(id){
  if (!id) return;
  var ids = scGetViewedStatusIds();
  if (ids.indexOf(id) !== -1) return;
  ids.push(id);
  try { localStorage.setItem("scStatusViewedIds", JSON.stringify(ids)); } catch (e) {}
  scRefreshStatusRings();
}
// בונה את צבע/עיצוב הטבעת של עיגול אחד: פריט בודד = צבע אחיד (ירוק אם לא נצפה, אפור אם כן);
// כמה פריטים = טבעת מחולקת לפלחים שווים (conic-gradient), עם פס לבן דק מפריד בין כל שני
// פלחים, כל פלח בצבעו לפי מצב הצפייה שלו בנפרד.
function scStatusRingCss(items, viewedIds){
  var n = items.length;
  if (!n) return "#25D366";
  var colorFor = function(item){ return viewedIds.indexOf(item.id) !== -1 ? "#c7c7c7" : "#25D366"; };
  if (n === 1) return colorFor(items[0]);
  var gap = 6, per = 360 / n, stops = [];
  for (var i = 0; i < n; i++) {
    var segStart = i * per, segEnd = (i + 1) * per;
    var innerStart = segStart + gap / 2, innerEnd = segEnd - gap / 2;
    stops.push("#fff " + segStart + "deg " + innerStart + "deg");
    stops.push(colorFor(items[i]) + " " + innerStart + "deg " + innerEnd + "deg");
    stops.push("#fff " + innerEnd + "deg " + segEnd + "deg");
  }
  return "conic-gradient(" + stops.join(",") + ")";
}
function scRefreshStatusRings(){
  var viewedIds = scGetViewedStatusIds();
  var circles = document.querySelectorAll(".sc-status-circle");
  for (var i = 0; i < circles.length; i++) {
    var el = circles[i];
    var items = [];
    try { items = JSON.parse(el.getAttribute("data-items") || "[]"); } catch (e) {}
    el.style.background = scStatusRingCss(items, viewedIds);
  }
}
scRefreshStatusRings();

// ---- הגנת "טיוטה" על טפסי המלצה (2026-09-06) ----
// דיווח + סרטון: לקוחה (שהיא גם עצמאית, ועברה למצב לקוחה) כתבה המלצה שלמה על עצמאית, צירפה
// תמונה מגלריית הטלפון, לחצה "שליחה" - וקיבלה שגיאה "צריך לכתוב כמה מילים על החוויה", עם
// התיבה ריקה מחדש. זה כנראה לא קשור לקוד של האתר עצמו: בטלפונים רבים (בעיקר עם פחות זיכרון
// פנוי), פתיחת בורר התמונות של המכשיר (כדי לצרף תמונה) גורמת לדפדפן לפעמים לרענן את העמוד
// ברקע כדי לפנות זיכרון - וזה מוחק כל טקסט שהיא כבר הקלידה בטופס, בלי שהיא בכלל שמה לב, לפני
// שהיא בכלל לחצה "שליחה". אין דרך למנוע את זה בצד השרת (זו התנהגות של הדפדפן/מערכת ההפעלה),
// אז הפתרון הוא לגבות את הטקסט כל הזמן: כל הקלדה בתיבה (ר' oninput="scSaveReviewDraft(this)"
// ב-reviewFormHtml ו-GET /reviews) נשמרת מיד ב-localStorage של הדפדפן (שורד רענון עמוד, בניגוד
// למצב ה-DOM), ובכל טעינת עמוד (ר' scRestoreReviewDrafts למטה) אם יש טיוטה שמורה והתיבה עדיין
// ריקה, הטקסט חוזר אליה אוטומטית. טיוטה של המלצה שכבר הוגשה בהצלחה (data-sc-has-existing="1",
// או הגעה עם ?ok= בכתובת - סימן שההגשה הקודמת הצליחה) נמחקת כדי שלא תופיע שוב בטעות.
function scSaveReviewDraft(textarea){
  var form = textarea.closest("form");
  var key = form && form.getAttribute("data-sc-review-draft-key");
  if (!key) return;
  try {
    if (textarea.value.trim()) localStorage.setItem(key, textarea.value);
    else localStorage.removeItem(key);
  } catch (e) {}
}
function scRestoreReviewDrafts(){
  var justSucceeded = false;
  try { justSucceeded = !!new URLSearchParams(window.location.search).get("ok"); } catch (e) {}
  var forms = document.querySelectorAll("form[data-sc-review-draft-key]");
  for (var i = 0; i < forms.length; i++) {
    var form = forms[i];
    var key = form.getAttribute("data-sc-review-draft-key");
    var hasExisting = form.getAttribute("data-sc-has-existing") === "1";
    var textarea = form.querySelector("textarea[name='text']");
    if (!key || !textarea) continue;
    if (hasExisting || justSucceeded) { try { localStorage.removeItem(key); } catch (e) {} continue; }
    if (textarea.value.trim()) continue;
    var draft = null;
    try { draft = localStorage.getItem(key); } catch (e) {}
    if (draft) textarea.value = draft;
  }
}
scRestoreReviewDrafts();

function scOpenStatusViewer(el){
  try { scStatusItems = JSON.parse(el.getAttribute("data-items") || "[]"); } catch (e) { scStatusItems = []; }
  if (!scStatusItems.length) return;
  scStatusFreelancerName = el.getAttribute("data-name") || "";
  scStatusFreelancerId = el.getAttribute("data-freelancer-id") || "";
  // פותחת תמיד מהפריט הראשון שעוד לא נצפה (אם יש כזה) ולא תמיד מהראשון בסדר - בדיוק כמו
  // בווצאפ, כדי שלא תצטרך לדפדף שוב על מה שכבר ראתה.
  var viewedIds = scGetViewedStatusIds();
  var firstUnseen = 0;
  for (var i = 0; i < scStatusItems.length; i++) { if (viewedIds.indexOf(scStatusItems[i].id) === -1) { firstUnseen = i; break; } }
  scStatusIndex = firstUnseen;
  scRenderStatusViewer();
  var overlay = document.getElementById("scStatusViewer");
  if (overlay) overlay.style.display = "flex";
}
function scRenderStatusViewer(){
  var item = scStatusItems[scStatusIndex];
  if (!item) return;
  scMarkStatusViewed(item.id);
  var mediaWrap = document.getElementById("scStatusViewerMedia");
  if (mediaWrap) {
    mediaWrap.innerHTML = item.type === "video"
      ? '<video class="sc-status-viewer-media" src="' + item.url + '" autoplay muted playsinline controls></video>'
      : '<img class="sc-status-viewer-media" src="' + item.url + '" alt="" />';
  }
  var nameEl = document.getElementById("scStatusViewerName");
  if (nameEl) nameEl.textContent = scStatusFreelancerName;
  var countEl = document.getElementById("scStatusViewerHeartCount");
  if (countEl) countEl.textContent = item.heartCount || 0;
  var heartBtn = document.getElementById("scStatusViewerHeartBtn");
  if (heartBtn) {
    heartBtn.setAttribute("data-status-id", item.id);
    var liked = false;
    try { liked = localStorage.getItem("scStatusLiked::" + item.id) === "1"; } catch (e) {}
    heartBtn.firstChild && (heartBtn.firstChild.nodeValue = liked ? "💗 " : "🤍 ");
  }
  var shareBtn = document.getElementById("scStatusViewerShareBtn");
  if (shareBtn) {
    shareBtn.setAttribute("data-share-title", scStatusFreelancerName);
    shareBtn.setAttribute("data-share-url", window.location.origin + "/freelancer/" + scStatusFreelancerId);
    shareBtn.textContent = "שיתוף";
  }
  var profileLink = document.getElementById("scStatusViewerProfileLink");
  if (profileLink) profileLink.href = "/freelancer/" + scStatusFreelancerId;
  var prevBtn = document.getElementById("scStatusViewerPrev");
  var nextBtn = document.getElementById("scStatusViewerNext");
  if (prevBtn) prevBtn.style.display = scStatusItems.length > 1 ? "block" : "none";
  if (nextBtn) nextBtn.style.display = scStatusItems.length > 1 ? "block" : "none";
}
function scStatusViewerStep(dir){
  if (!scStatusItems.length) return;
  scStatusIndex = (scStatusIndex + dir + scStatusItems.length) % scStatusItems.length;
  scRenderStatusViewer();
}
function scCloseStatusViewerBtn(){
  var overlay = document.getElementById("scStatusViewer");
  if (overlay) overlay.style.display = "none";
  var mediaWrap = document.getElementById("scStatusViewerMedia");
  if (mediaWrap) mediaWrap.innerHTML = ""; // עוצר וידאו שמתנגן
}
function scCloseStatusViewer(evt){
  if (evt && evt.target && evt.target.id !== "scStatusViewer") return;
  scCloseStatusViewerBtn();
}
function scHeartStatus(btn){
  var id = btn.getAttribute("data-status-id");
  if (!id) return;
  var key = "scStatusLiked::" + id;
  var already = false;
  try { already = localStorage.getItem(key) === "1"; } catch (e) {}
  if (already) return;
  if (btn.firstChild) btn.firstChild.nodeValue = "💗 ";
  try { localStorage.setItem(key, "1"); } catch (e) {}
  var countEl = document.getElementById("scStatusViewerHeartCount");
  if (countEl) countEl.textContent = (parseInt(countEl.textContent || "0", 10) || 0) + 1;
  fetch("/status/" + id + "/heart", { method: "POST" }).catch(function(){});
}
// Free, automatic live-filtering of the currently-loaded results grid as she types or
// toggles the "reaches your home" checkbox - no page reload, no need to click a button.
function scLiveFilter(){
  var qInput = document.getElementById("scSearchQ");
  var homeInput = document.getElementById("scHomeVisitFilter");
  var q = qInput ? qInput.value.trim().toLowerCase() : "";
  var homeOnly = homeInput ? homeInput.checked : false;
  var dealInput = document.getElementById("scWithDealFilter");
  var dealOnly = dealInput ? dealInput.checked : false;
  var cards = document.querySelectorAll(".card[data-name]");
  var anyVisible = false;
  cards.forEach(function(card){
    var name = card.getAttribute("data-name") || "";
    var category = card.getAttribute("data-category") || "";
    var homeVisit = card.getAttribute("data-home-visit") === "1";
    var textMatch = !q || name.indexOf(q) !== -1 || category.indexOf(q) !== -1;
    var homeMatch = !homeOnly || homeVisit;
    var dealMatch = !dealOnly || card.getAttribute("data-has-deal") === "1";
    var match = textMatch && homeMatch && dealMatch;
    card.style.display = match ? "" : "none";
    if (match) anyVisible = true;
  });
  var noMatchMsg = document.getElementById("scNoLiveMatch");
  if (noMatchMsg) noMatchMsg.style.display = ((q || homeOnly || dealOnly) && !anyVisible) ? "" : "none";
}
// /search results view-mode switcher (מורחבת/בינונית/קומפקטית) - remembers her last choice
// in this browser via localStorage, so it stays put next time she searches, not just for
// this one page load.
var SC_RESULTS_VIEW_KEY = "scResultsView3"; // (update157) מפתח חדש: מנקה את "מצומצמת" שנשמרה אוטומטית אצל מבקרות בנייד
function scSetResultsView(mode, noSave){
  var grid = document.getElementById("scCardsGrid");
  if (grid) grid.setAttribute("data-view", mode);
  if (!noSave) { try { localStorage.setItem(SC_RESULTS_VIEW_KEY, mode); } catch (e) {} }
  var btns = document.querySelectorAll(".view-btn");
  for (var i = 0; i < btns.length; i++) {
    var isActive = btns[i].getAttribute("data-view-mode") === mode;
    btns[i].classList.toggle("active", isActive);
  }
}
function scInitResultsView(){
  var grid = document.getElementById("scCardsGrid");
  if (!grid) return;
  var saved = null;
  try { saved = localStorage.getItem(SC_RESULTS_VIEW_KEY); } catch (e) {}
  // (update157) בנייד ברירת המחדל היא תצוגה בינונית ("רגילה"), עם אפשרות לצמצם או להרחיב בכפתורי "תצוגה"
  if (saved) scSetResultsView(saved);
  // (update161) בטלפון ברירת המחדל מצומצמת - 2 כרטיסים בשורה (בלי לשמור אותה כבחירה של המשתמשת)
  else if (window.matchMedia && window.matchMedia("(max-width:720px)").matches) scSetResultsView("compact", true);
}
function scCloseModal(){
  var overlay = document.getElementById("scWelcomeModal");
  if (overlay) overlay.remove();
  try { sessionStorage.setItem("scWelcomeSeen", "1"); } catch (e) {}
}
document.addEventListener("DOMContentLoaded", function () {
  try { if (sessionStorage.getItem("scWelcomeSeen")) { var m = document.getElementById("scWelcomeModal"); if (m) m.remove(); } } catch (e) {}
});
function scEsc(s){
  var d = document.createElement("div");
  d.innerText = s || "";
  return d.innerHTML;
}
function scReadFileAsDataUrl(input, callback){
  if (!input || !input.files || !input.files[0]) return callback(null);
  var reader = new FileReader();
  reader.onload = function(e){ callback(e.target.result); };
  reader.onerror = function(){ callback(null); };
  reader.readAsDataURL(input.files[0]);
}
function scShowJoinPreview(){
  var form = document.getElementById("scJoinForm");
  if (!form) return;
  var name = form.businessName.value.trim() || "שם העסק שלך";
  var catSelect = form.categoryId;
  var category = (catSelect && catSelect.selectedIndex > 0) ? catSelect.options[catSelect.selectedIndex].text : "";
  if (catSelect && catSelect.value === "__other__" && form.customCategory) category = form.customCategory.value.trim() || category;
  var subcatBox = document.getElementById("scSubcatBox");
  var subcat = "";
  if (subcatBox) {
    var checkedSubcats = subcatBox.querySelectorAll("input[type=checkbox]:checked");
    var subcatNamesArr = [];
    checkedSubcats.forEach(function(cb){
      var lbl = cb.closest("label");
      if (lbl) subcatNamesArr.push(lbl.textContent.trim());
    });
    subcat = subcatNamesArr.join(", ");
  }
  if (catSelect && catSelect.value === "__other__" && form.customSubcategory) subcat = form.customSubcategory.value.trim() || subcat;
  var citySelect = form.cityId;
  var city = (citySelect && citySelect.selectedIndex > 0) ? citySelect.options[citySelect.selectedIndex].text : "";
  var dealText = form.dealText.value.trim() || "ההטבה שתבחרי תופיע כאן";
  var tier = form.tier ? form.tier.value : "basic";
  var icon = scCategoryIcon(category);
  scReadFileAsDataUrl(form.logo, function(logoUrl){
      var avatarUrl = logoUrl;
      var avatarHtml = avatarUrl
        ? '<div class="card-photo" style="background-image:url(' + avatarUrl + ');background-size:cover;background-position:center;"></div>'
        : '<div class="card-photo">' + scEsc(name.charAt(0) || "?") + '</div>';
      var badges = [];
      var html = '<div class="card" style="max-width:260px;">' + avatarHtml +
        '<div class="card-body">' +
        '<h3>' + scEsc(name) + '</h3>' +
        '<div class="card-divider"><span class="heart-dot">♥</span></div>' +
        '<div class="sc-card-sub" style="display:flex;align-items:center;gap:6px;justify-content:center;"><span>' + icon + '</span><span>' + scEsc(subcat || category || "התחום שלך") + '</span></div>' +
        '<div class="muted" style="display:flex;align-items:center;gap:6px;justify-content:center;"><span>📍</span><span>' + scEsc(city) + '</span></div>' +
        (badges.length ? '<div class="card-badges">' + badges.join(" ") + '</div>' : "") +
        '<div class="deal-box">🎁 ' + scEsc(dealText) + '</div></div></div>';
      var holder = document.getElementById("scPreviewCardHolder");
      if (holder) holder.innerHTML = html;
      var modal = document.getElementById("scPreviewModal");
      if (modal) modal.style.display = "flex";
  });
}
function scClosePreview(){
  var modal = document.getElementById("scPreviewModal");
  if (modal) modal.style.display = "none";
}
function scConfirmJoinSubmit(){
  var form = document.getElementById("scJoinForm");
  if (form) form.submit();
}
function scRevealCoupon(id, btn, listingId){
  var el = document.getElementById(listingId ? ("scCoupon-" + id + "-" + listingId) : ("scCoupon-" + id));
  if (el) el.style.display = "block";
  if (btn) btn.style.display = "none";
  var body = listingId ? ("listingId=" + encodeURIComponent(listingId)) : "";
  fetch("/freelancer/" + id + "/reveal-coupon", { method: "POST", body: body }).catch(function(){});
}
// Like button for the homepage weekly quote - open to any visitor, not just registered
// customers/freelancers. Updates the visible count optimistically (heart fills in, count +1)
// and remembers the like in localStorage (keyed by whichever freelancer's quote it was, or
// "default" for the admin's fallback message) so the same browser can't like it again, even
// across page reloads or if her quote comes up again in a future rotation. The actual POST is
// fire-and-forget, same pattern as scRevealCoupon above.
function scLikeRace(btn) {
  var key = btn.getAttribute("data-like-key") || "";
  var storageKey = "scRaceLiked::" + key;
  var already = false;
  try { already = localStorage.getItem(storageKey) === "1"; } catch (e) {}
  if (already || btn.disabled) return;
  btn.disabled = true;
  btn.classList.add("liked");
  var iconEl = btn.querySelector(".weekly-tip-like-icon");
  if (iconEl) iconEl.textContent = "❤️";
  var countEl = btn.querySelector(".weekly-tip-like-count");
  if (countEl) countEl.textContent = String((parseInt(countEl.textContent, 10) || 0) + 1);
  try { localStorage.setItem(storageKey, "1"); } catch (e) {}
  fetch("/race/like", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "key=" + encodeURIComponent(key) }).catch(function () {});
}
function scLikeWeeklyQuote(btn) {
  var key = btn.getAttribute("data-like-key") || "default";
  var storageKey = "scWeeklyLiked::" + key;
  var already = false;
  try { already = localStorage.getItem(storageKey) === "1"; } catch (e) {}
  if (already || btn.disabled) return;
  btn.disabled = true;
  btn.classList.add("liked");
  var iconEl = btn.querySelector(".weekly-tip-like-icon");
  if (iconEl) iconEl.textContent = "❤️";
  var countEl = btn.querySelector(".weekly-tip-like-count");
  if (countEl) countEl.textContent = String((parseInt(countEl.textContent, 10) || 0) + 1);
  try { localStorage.setItem(storageKey, "1"); } catch (e) {}
  fetch("/weekly-quote/like", { method: "POST" }).catch(function () {});
}
document.addEventListener("DOMContentLoaded", function () {
  var btn = document.getElementById("scWeeklyLike");
  if (!btn) return;
  var key = btn.getAttribute("data-like-key") || "default";
  var already = false;
  try { already = localStorage.getItem("scWeeklyLiked::" + key) === "1"; } catch (e) {}
  if (already) {
    btn.disabled = true;
    btn.classList.add("liked");
    var iconEl = btn.querySelector(".weekly-tip-like-icon");
    if (iconEl) iconEl.textContent = "❤️";
  }
});
// "Heart" reaction button at the bottom of a story (see storyDetailHtml in server.js) - same
// open-to-anyone, one-per-browser pattern as scLikeWeeklyQuote above, just keyed by story id
// instead of freelancer id.
function scLikeStory(btn) {
  var storyId = btn.getAttribute("data-story-id");
  var storageKey = "scStoryLiked::" + storyId;
  var already = false;
  try { already = localStorage.getItem(storageKey) === "1"; } catch (e) {}
  if (already || btn.disabled) return;
  btn.disabled = true;
  btn.classList.add("liked");
  var iconEl = btn.querySelector(".story-like-icon");
  if (iconEl) iconEl.textContent = "❤️";
  var countEl = btn.querySelector(".story-like-count");
  if (countEl) countEl.textContent = String((parseInt(countEl.textContent, 10) || 0) + 1);
  try { localStorage.setItem(storageKey, "1"); } catch (e) {}
  fetch("/stories/" + storyId + "/like", { method: "POST" }).catch(function () {});
}
document.addEventListener("DOMContentLoaded", function () {
  var btns = document.querySelectorAll(".story-like-btn");
  btns.forEach(function (btn) {
    var storyId = btn.getAttribute("data-story-id");
    var already = false;
    try { already = localStorage.getItem("scStoryLiked::" + storyId) === "1"; } catch (e) {}
    if (already) {
      btn.disabled = true;
      btn.classList.add("liked");
      var iconEl = btn.querySelector(".story-like-icon");
      if (iconEl) iconEl.textContent = "❤️";
    }
  });
});
// Turns each ".sc-star-input" widget (a row of star spans plus a hidden "rating" input)
// into a clickable rating picker - runs immediately since this script tag sits at the end
// of the body, so every star widget already exists in the DOM by the time this executes.
function scInitStarInputs(){
  var groups = document.querySelectorAll(".sc-star-input");
  for (var i = 0; i < groups.length; i++) {
    (function(group){
      var stars = group.querySelectorAll(".sc-star");
      var hidden = group.querySelector("input[type=hidden]");
      function render(v){
        for (var j = 0; j < stars.length; j++) {
          var sv = Number(stars[j].getAttribute("data-v"));
          stars[j].classList.toggle("sc-star-filled", sv <= v);
          stars[j].textContent = sv <= v ? "★" : "☆";
        }
      }
      for (var k = 0; k < stars.length; k++) {
        (function(star){
          star.addEventListener("click", function(){
            var v = Number(star.getAttribute("data-v"));
            if (hidden) hidden.value = v;
            render(v);
          });
        })(stars[k]);
      }
    })(groups[i]);
  }
}
scInitStarInputs();
scInitResultsView();

// ---- highlight the nav link matching the current page, with the exact same styling as
// its own :hover state (see the .nav-active CSS rules riding along each nav-link selector) ----
function scInitNavActive(){
  var path = window.location.pathname.replace(/\\/+$/, "") || "/";
  var links = document.querySelectorAll(".main-nav .nav-link");
  for (var i = 0; i < links.length; i++) {
    var href = links[i].getAttribute("href");
    if (!href) continue;
    var linkPath = href.replace(/\\/+$/, "") || "/";
    var isMatch = linkPath === "/" ? path === "/" : (path === linkPath || path.indexOf(linkPath + "/") === 0);
    if (isMatch) links[i].classList.add("nav-active");
  }
}
scInitNavActive();

// ---- admin panel: simple client-side search over the "העצמאיות שכבר איתנו" table ----
function scFilterAdminFreelancers(q){
  var table = document.getElementById("scActiveFreelancersTable");
  if (!table) return;
  var query = (q || "").trim().toLowerCase();
  var rows = table.querySelectorAll("tr");
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (row.querySelector("th")) continue;
    var text = row.textContent.toLowerCase();
    row.style.display = (!query || text.indexOf(query) !== -1) ? "" : "none";
  }
}

// ---- "הזירה" - toggle showing/hiding the answers under an arena question ----
function scArenaToggle(id, btn){
  var el = document.getElementById(id);
  if (!el) return;
  var show = el.style.display !== "block";
  el.style.display = show ? "block" : "none";
  btn.textContent = show ? btn.getAttribute("data-hide") : btn.getAttribute("data-show");
}
// ---- "הזירה" - 3 big tab buttons instead of all 3 sections stacked and visible at once.
// Only one section shows at a time, opened by clicking its button; nothing is open by default
// unless a deep link (hash anchor from a poll/consultation redirect, or a ?tab= query param
// set after submitting one of the forms) says otherwise. ----
function scArenaShowTab(n, btn){
  for (var i = 1; i <= 3; i++) {
    var sec = document.getElementById("arenaTab" + i);
    if (sec) sec.style.display = (i === n) ? "block" : "none";
  }
  var btns = document.querySelectorAll(".arena-tab-btn");
  for (var j = 0; j < btns.length; j++) btns[j].classList.remove("active");
  var activeBtn = btn || btns[n - 1];
  if (activeBtn) activeBtn.classList.add("active");
  // תג "🥊 הזירה" בתפריט (ר' arenaUnseenPollCount למעלה) נוגע רק בלשונית 3 (הסקרים) - מסמנת
  // "נראה" בשרת רק ברגע שהיא באמת פותחת את הלשונית הזו (בין אם בלחיצה ובין אם דרך קישור עמוק
  // שנוחת ישר עליה), לא סתם מהכניסה ל-/arena - לפי בקשה מפורשת, כדי שהמספר לא ייעלם לפני
  // שהיא בכלל ראתה את הסקר החדש. fire-and-forget בכוונה - גם אם זה נכשל (או שהיא לא מחוברת
  // בכלל), אין שום צורך לעכב או לשנות את מה שכבר קורה על המסך.
  if (n === 3 && typeof SC_LOGGED_IN !== "undefined" && SC_LOGGED_IN) {
    fetch("/arena/mark-seen", { method: "POST" }).catch(function () {});
  }
  // On a phone, the hero text + 3 tab buttons above fill most (or all) of the screen, so
  // picking a tab used to leave its content sitting below the fold - she'd have to notice and
  // scroll down herself to realize anything happened. This brings the freshly-opened section
  // into view automatically (only when a real tap triggered it, i.e. btn is set - not on the
  // initial deep-link-into-a-specific-card load a few lines below, which already does its own
  // scrollIntoView). The tab buttons themselves are untouched and stay reachable by scrolling
  // back up, so switching between tabs still works exactly as before.
  if (btn && window.innerWidth <= 640) {
    var shownSec = document.getElementById("arenaTab" + n);
    if (shownSec) setTimeout(function(){ shownSec.scrollIntoView({ behavior: "smooth", block: "start" }); }, 30);
  }
}
(function(){
  if (!document.getElementById("arenaTab1")) return; // not on the arena page
  var hash = window.location.hash || "";
  var tab = null;
  if (hash.indexOf("#consultation-") === 0) tab = 2;
  else if (hash.indexOf("#poll-") === 0) tab = 3;
  else {
    var qsTab = new URLSearchParams(window.location.search).get("tab");
    if (qsTab) tab = Number(qsTab);
  }
  if (tab >= 1 && tab <= 3) {
    scArenaShowTab(tab);
    if (hash) {
      setTimeout(function(){
        var el = document.querySelector(hash);
        if (el) el.scrollIntoView({ block: "center" });
      }, 60);
    }
  }
})();
// Copies a poll's share link to the clipboard when the "העתקת קישור" button is clicked.
function scArenaCopyLink(id, btn){
  var el = document.getElementById(id);
  if (!el) return;
  var text = el.textContent || el.innerText;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(function(){
      var original = btn.textContent;
      btn.textContent = "הקישור הועתק!";
      setTimeout(function(){ btn.textContent = original; }, 1800);
    }).catch(function(){});
  }
}

// ---- Accessibility toolbar: font size, high contrast, underline links, stop animations ----
// Preferences persist across full page loads via localStorage (this site has no SPA/in-memory
// state, so localStorage - not an in-memory variable - is the correct persistence choice here).
(function(){
  var STORE_KEY = "scA11yPrefs";
  function loadPrefs(){
    try {
      var raw = localStorage.getItem(STORE_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch (e) { return {}; }
  }
  function savePrefs(p){
    try { localStorage.setItem(STORE_KEY, JSON.stringify(p)); } catch (e) {}
  }
  var prefs = Object.assign({ fontStep: 0, contrast: false, underline: false, noAnim: false }, loadPrefs());

  function apply(){
    var root = document.documentElement;
    root.style.fontSize = (19 + prefs.fontStep * 2) + "px";
    document.body.classList.toggle("sc-a11y-contrast", !!prefs.contrast);
    document.body.classList.toggle("sc-a11y-underline", !!prefs.underline);
    document.body.classList.toggle("sc-a11y-noanim", !!prefs.noAnim);
    var fontLabel = document.getElementById("scA11yFontLabel");
    if (fontLabel) fontLabel.textContent = "גודל טקסט: " + (100 + prefs.fontStep * 10) + "%";
    ["scA11yContrastBtn","scA11yUnderlineBtn","scA11yAnimBtn"].forEach(function(id){
      var btn = document.getElementById(id);
      if (btn) btn.setAttribute("aria-pressed", id === "scA11yContrastBtn" ? !!prefs.contrast : id === "scA11yUnderlineBtn" ? !!prefs.underline : !!prefs.noAnim);
    });
  }

  window.scA11yFont = function(delta){
    prefs.fontStep = Math.max(-2, Math.min(5, prefs.fontStep + delta));
    savePrefs(prefs); apply();
  };
  window.scA11yFontReset = function(){
    prefs.fontStep = 0; savePrefs(prefs); apply();
  };
  window.scA11yToggle = function(key){
    prefs[key] = !prefs[key]; savePrefs(prefs); apply();
  };
  window.scA11yTogglePanel = function(){
    var panel = document.getElementById("scA11yPanel");
    if (!panel) return;
    var open = panel.style.display !== "none";
    panel.style.display = open ? "none" : "block";
    var btn = document.getElementById("scA11yToggleBtn");
    if (btn) btn.setAttribute("aria-expanded", String(!open));
  };

  apply();
})();

// הסתרת הסרגל העליון (site-header-sticky, כולל הלוגו) בגלילה למטה במובייל, לפי בקשה מפורשת
// 2026-09-14: "כשגוללים בפלאפון למטה אז הסרגל העליון והלוגו יעלמו... ואם גוללים למעלה הם
// חוזרים לאט לאט". רץ רק כש-window.innerWidth<=720 (אותו breakpoint שכבר בשימוש בכל האתר,
// למשל .race-number) - בדסקטופ הכותרת נשארת sticky כרגיל, בלי נגיעה. מוסיף/מוריד את המחלקה
// sc-header-hidden (הטרנזישן/טרנספורם עצמם מוגדרים ב-CSS, כולל משך 0.5s לחזרה "לאט לאט").
// מתעלם מהבדלים זעירים (±6px, ריצוד תת-פיקסל בחלק מהדפדפנים) ותמיד מציג את הכותרת קרוב לראש
// הדף (עד 80px) כדי שלא תיעלם מיד כשמתחילים לגלול.
(function(){
  var header = document.querySelector(".site-header-sticky");
  if (!header) return;
  var inner = document.getElementById("scSiteHeader");
  function setH(){ if (inner) header.style.setProperty("--sc-hdr-h", inner.offsetHeight + "px"); }
  setH();
  window.addEventListener("resize", setH);
  window.addEventListener("load", setH);
  var lastY = window.scrollY || window.pageYOffset || 0;
  var ticking = false;
  var THRESHOLD = 6;
  var TOP_ZONE = 80;
  function onScroll(){
    ticking = false;
    var y = window.scrollY || window.pageYOffset || 0;
    var diff = y - lastY;
    var menu = document.getElementById("scMobileMenu");
    var menuOpen = menu && !menu.hidden;
    var more = document.querySelector(".sc-more[open]");
    if (y <= TOP_ZONE || menuOpen || more) {
      header.classList.remove("sc-header-hidden");
    } else if (diff > THRESHOLD) {
      setH();
      header.classList.add("sc-header-hidden");
    } else if (diff < -THRESHOLD) {
      header.classList.remove("sc-header-hidden");
    }
    lastY = y;
  }
  window.addEventListener("scroll", function(){
    if (!ticking) { ticking = true; window.requestAnimationFrame(onScroll); }
  }, { passive: true });
})();

// ---- כרטיסים: פעולות מהירות + מועדפות ----
function scCardGo(e, el){
  e.preventDefault(); e.stopPropagation();
  var h = el.getAttribute("data-href");
  if (!h) return;
  if (el.getAttribute("data-blank")) window.open(h, "_blank", "noopener"); else window.location.href = h;
}
/*SC_CM_START*/
// ---- חלון קופץ לכרטיסי עסקים (2026-10) - לחיצה על כרטיס בחיפוש/בית/קטגוריה פותחת את הפרופיל בחלון
// מעוגל מעל הדף (iframe עם ?embed=1, ר' EMBED ב-page()) במקום לעבור לעמוד אחר. קישור הכרטיס עצמו
// נשאר רגיל (קליק אמצעי / Ctrl / פתיחה בלשונית חדשה עובדים כרגיל). כפתור "חזרה" של הדפדפן/טלפון
// סוגר את החלון ולא יוצא מהדף. לא פעיל בתוך החלון עצמו (כדי לא לפתוח חלון בתוך חלון).
var scCardModalOpen = false;
function scOpenCardModal(href, fromPop){
  var ov = document.getElementById("scCardModal");
  if (!ov) {
    ov = document.createElement("div");
    ov.id = "scCardModal"; ov.className = "sc-cm-overlay";
    ov.setAttribute("role", "dialog"); ov.setAttribute("aria-modal", "true"); ov.setAttribute("aria-label", "פרופיל עסק");
    ov.innerHTML = '<div class="sc-cm-box"><button type="button" class="sc-cm-close" aria-label="סגירה">✕</button><a class="sc-cm-full" id="scCmFull" href="#">לדף המלא ↗</a><div class="sc-cm-loading" id="scCmLoading">טוענת…</div><iframe id="scCmFrame" title="פרופיל עסק"></iframe></div>';
    document.body.appendChild(ov);
    ov.addEventListener("click", function(e){ if (e.target === ov) scCloseCardModal(); });
    ov.querySelector(".sc-cm-close").addEventListener("click", function(){ scCloseCardModal(); });
    document.getElementById("scCmFrame").addEventListener("load", function(){ var l = document.getElementById("scCmLoading"); if (l) l.style.display = "none"; });
  }
  var sep = href.indexOf("?") === -1 ? "?" : "&";
  var fr = document.getElementById("scCmFrame");
  document.getElementById("scCmLoading").style.display = "block";
  fr.src = href + sep + "embed=1";
  document.getElementById("scCmFull").setAttribute("href", href);
  ov.classList.add("open");
  document.documentElement.style.overflow = "hidden";
  scCardModalOpen = true;
  if (!fromPop) { try { history.pushState({ scCardModal: 1 }, ""); } catch (e) {} }
}
function scCloseCardModal(fromPop){
  var ov = document.getElementById("scCardModal");
  if (!ov || !scCardModalOpen) return;
  ov.classList.remove("open");
  document.getElementById("scCmFrame").src = "about:blank";
  document.documentElement.style.overflow = "";
  scCardModalOpen = false;
  if (!fromPop) { try { if (history.state && history.state.scCardModal) history.back(); } catch (e) {} }
}
window.addEventListener("popstate", function(){ if (scCardModalOpen) scCloseCardModal(true); });
document.addEventListener("keydown", function(e){ if (e.key === "Escape" && scCardModalOpen) scCloseCardModal(); });
document.addEventListener("click", function(e){
  if (window.self !== window.top || window.SC_NO_CARD_MODAL) return;
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  var a = e.target && e.target.closest ? e.target.closest("a.card") : null;
  if (!a) return;
  var h = a.getAttribute("href") || "";
  if (!/^\\/freelancer\\/[^\\/?#]+(\\/listing\\/[^\\/?#]+)?$/.test(h)) return;
  e.preventDefault();
  scOpenCardModal(h);
});
/*SC_CM_END*/
function scToast(msg){
  var t = document.createElement("div");
  t.className = "sc-toast"; t.setAttribute("role", "status"); t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(function(){ t.remove(); }, 2800);
}
function scFavLocalGet(){ try { return JSON.parse(localStorage.getItem("scFavs") || "[]"); } catch (e) { return []; } }
function scFavLocalSet(a){ try { localStorage.setItem("scFavs", JSON.stringify(a)); } catch (e) {} }
function scFavPaint(){
  var keys = window.SC_FAV_KEYS || scFavLocalGet();
  var set = {};
  keys.forEach(function(k){ set[k] = 1; });
  document.querySelectorAll("[data-fav]").forEach(function(el){
    var on = !!set[el.getAttribute("data-fav")];
    el.textContent = on ? "❤️" : "🤍";
    el.setAttribute("aria-pressed", on ? "true" : "false");
    el.setAttribute("aria-label", on ? "הסרה מהמועדפות" : "הוספה למועדפות");
  });
}
function scCardFav(e, el){
  e.preventDefault(); e.stopPropagation();
  var key = el.getAttribute("data-fav");
  if (!key) return;
  if (window.SC_FAV_KEYS) {
    fetch("/favorite/toggle", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "key=" + encodeURIComponent(key) })
      .then(function(r){ return r.json(); })
      .then(function(j){ if (j && j.ok) { window.SC_FAV_KEYS = j.favorites; scFavPaint(); scToast(j.fav ? "נוסף למועדפות ❤️" : "הוסר מהמועדפות"); } })
      .catch(function(){});
  } else {
    var arr = scFavLocalGet();
    var i = arr.indexOf(key);
    if (i === -1) arr.push(key); else arr.splice(i, 1);
    scFavLocalSet(arr);
    scFavPaint();
    scToast(i === -1 ? "נשמר במכשיר הזה ❤️ (הרשמי כלקוחה כדי לשמור בחשבון)" : "הוסר מהמועדפות");
  }
}
scFavPaint();

// ---- תפריט נייד (☰), תפריט "עוד" בדסקטופ, והדגשת הפריט הפעיל בתפריט התחתון ----
function scToggleMobileMenu(force){
  var menu = document.getElementById("scMobileMenu");
  var btn = document.getElementById("scBurger");
  if (!menu) return;
  var open = typeof force === "boolean" ? force : menu.hidden;
  menu.hidden = !open;
  if (btn) btn.setAttribute("aria-expanded", open ? "true" : "false");
}
(function(){
  document.addEventListener("click", function(e){
    var mores = document.querySelectorAll(".sc-more[open]");
    for (var mi = 0; mi < mores.length; mi++) { if (!mores[mi].contains(e.target)) mores[mi].removeAttribute("open"); }
    var menu = document.getElementById("scMobileMenu");
    if (menu && !menu.hidden && !menu.contains(e.target) && !(e.target.closest && e.target.closest("#scBurger"))) scToggleMobileMenu(false);
  });
  document.addEventListener("keydown", function(e){
    if (e.key === "Escape") {
      var mores2 = document.querySelectorAll(".sc-more[open]");
      for (var mj = 0; mj < mores2.length; mj++) mores2[mj].removeAttribute("open");
      scToggleMobileMenu(false);
    }
  });
  var path = window.location.pathname.replace(/\\/+$/, "") || "/";
  var items = document.querySelectorAll("#scBottomNav a[data-bn]");
  var bestEl = null, bestLen = 0;
  for (var i = 0; i < items.length; i++) {
    var hp = items[i].getAttribute("data-bn");
    var hit = path === hp || path.indexOf(hp + "/") === 0;
    if (!hit && hp !== "/login" && hp !== "/account" && hp !== "/admin" && hp !== "/freelancer-dashboard") continue;
    if (!hit && (path === "/login" || path.indexOf("/account") === 0 || path.indexOf("/freelancer-dashboard") === 0 || path.indexOf("/admin") === 0)) hit = true;
    if (hit && hp.length > bestLen) { bestEl = items[i]; bestLen = hp.length; }
  }
  if (bestEl) bestEl.classList.add("active");
  if (typeof scRestackBottomBanners === "function") scRestackBottomBanners();
})();
</script>
<div class="sc-a11y-widget">
  <button type="button" id="scA11yToggleBtn" class="sc-a11y-toggle" onclick="scA11yTogglePanel()" aria-haspopup="true" aria-expanded="false" aria-controls="scA11yPanel" aria-label="${NF ? "אפשרויות נגישות" : "עזרה ונגישות"}">
    <span aria-hidden="true">♿</span>
  </button>
  <div id="scA11yPanel" class="sc-a11y-panel" style="display:none;" role="region" aria-label="אפשרויות נגישות">
    ${NF ? "" : `<a href="/support" class="sc-a11y-row-btn" style="display:block;text-align:center;text-decoration:none;font-weight:800;">🎧 לתמיכה: דברי איתנו</a>`}
    <div id="scA11yFontLabel" style="font-weight:700;margin-bottom:6px;">גודל טקסט: 100%</div>
    <div style="display:flex;gap:8px;margin-bottom:12px;">
      <button type="button" onclick="scA11yFont(-1)" aria-label="הקטני טקסט">א-</button>
      <button type="button" onclick="scA11yFontReset()" aria-label="אפס גודל טקסט">איפוס</button>
      <button type="button" onclick="scA11yFont(1)" aria-label="הגדילי טקסט">א+</button>
    </div>
    <button type="button" id="scA11yContrastBtn" class="sc-a11y-row-btn" onclick="scA11yToggle('contrast')" aria-pressed="false">ניגודיות גבוהה</button>
    <button type="button" id="scA11yUnderlineBtn" class="sc-a11y-row-btn" onclick="scA11yToggle('underline')" aria-pressed="false">הדגשת קישורים</button>
    <button type="button" id="scA11yAnimBtn" class="sc-a11y-row-btn" onclick="scA11yToggle('noAnim')" aria-pressed="false">עצירת אנימציות</button>
    <a href="/accessibility" class="sc-a11y-row-btn" style="display:block;text-align:center;text-decoration:none;">הצהרת נגישות</a>
  </div>
</div>
<div class="sc-signature" aria-hidden="true"><img src="/signature.svg?v=2" alt="" width="66" height="19" /></div>
</body>
</html>`;
  // מצב נטפרי: מסירים לגמרי את קוד החלון הקופץ של הכרטיסים (iframe וכו') - הוא לא פעיל שם ולא צריך להופיע בקוד.
  // בנטפרי מסירים גם הערות CSS (שמזכירות זירה/קהילה/סיפורים וכו') - הן לא משפיעות על העיצוב.
  return NF ? pageHtml.replace(/\/\*SC_CM_START\*\/[\s\S]*?\/\*SC_CM_END\*\//g, "").replace(/\.sc-cm-[a-z-]+[^{]*\{[^}]*\}\n?/g, "").replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, (m) => m.replace(/\/\*[\s\S]*?\*\//g, "")) : pageHtml;
}

module.exports = { extAdsEdgeHtml, homeExtAdHtml, EXT_AD_PAGES, homeCirclesHtml, page, esc, categoryIcon, cityAutocompleteHtml, breadcrumbHtml, featuredStripHtml, imgSrc, IMG_CACHE, statusCirclesList };
