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
    { href: "/arena", label: "זירה", icon: "chat", rail: true, row: true },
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
  return railItems(d, "row").filter((x) => x.row || x.rowId).map((x) => {
    const href = x.rowHref === "__story__" ? (storyHref || "/stories") : (x.rowHref || x.href);
    return `<a class="sc-h3-c" href="${href}"${x.rowId ? ` id="${x.rowId}"` : ""}><span class="sc-h3-ring">${railIcon(x.icon, 38)}</span><span class="sc-h3-clabel">${x.label}</span></a>`;
  }).join("");
}

// update168: הלוגו של SheCan (חתוך, רקע שקוף) - מוצג בכותרת כשלא הועלה לוגו אחר דרך הניהול (siteLogoDataUri)
const DEFAULT_SITE_LOGO = "data:image/png;base64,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";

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
  ${isHome && (NFN && settings.netfreeTopBannerDataUri) ? `<div class="top-banner-wrap"><a href="/" aria-label="חזרה לדף הבית"><img src="${esc(NFN ? settings.netfreeTopBannerDataUri : settings.topBannerDataUri)}" alt="${NFN ? esc(nfBrand) : "SheCan"}" class="top-banner" /></a></div>` : ""}
  <div class="site-header-sticky${NFN ? "" : " sc-h3-wrap"}" id="scStickyHeader">
    ${NFN ? "" : `<header class="site-header sc-h4" role="banner" id="scSiteHeader">
      <div class="sc-h4-inner">
        <a href="/" class="sc-h4-brand" aria-label="SheCan - דף הבית"><span class="sc-bsd">בס"ד</span><img src="${esc(settings.siteLogoDataUri ? imgSrc(settings.siteLogoDataUri) : imgSrc(DEFAULT_SITE_LOGO))}" alt="SheCan - הבית של העצמאיות בישראל" class="sc-h4-logo" /></a>
        <nav class="sc-h4-nav" aria-label="ניווט ראשי"><a href="/search">חיפוש</a><a href="/deals">הטבות</a><a href="/jobs">דרושות</a><a href="/stories">סיפורי השראה</a><a href="/arena">זירה</a></nav>
        <div class="sc-h4-actions">
          <a class="sc-h4-fav" href="${favHref}" aria-label="המועדפות שלי" title="המועדפות שלי">${railIcon("heart", 22)}${favCount ? `<span class="sc-h4-favn">${favCount}</span>` : ""}</a>
          <a class="sc-h4-my" href="${myHref}" title="${myLabel}">${railIcon("user", 22)}<span class="sc-h4-mylabel">${myLabel}</span></a>
          <a class="sc-h4-pub" href="/join"><span aria-hidden="true">📣</span> פרסום עסק</a>
          <button type="button" class="sc-h3-menu${opts.noRail ? " sc-h3-menu-always" : ""}" id="scBurger" aria-label="תפריט" aria-expanded="false" aria-controls="scMobileMenu" onclick="scToggleMobileMenu()"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg></button>
        </div>
        ${mobileMenuHtml}
      </div>
    </header>`}
    ${NFN ? `<header class="site-header" role="banner" id="scSiteHeader">
      <div class="container header-inner sc-hdr">
        <button type="button" class="sc-burger" id="scBurger" aria-label="תפריט" aria-expanded="false" aria-controls="scMobileMenu" onclick="scToggleMobileMenu()">☰</button>
        <a href="/" class="brand sc-brand" aria-label="SheCan - דף הבית">${brandInner}<span class="sc-bsd">בס"ד</span></a>
        <nav class="main-nav sc-main-nav" aria-label="ניווט ראשי">
          ${NFN ? `<a class="nav-link" href="/">דף הבית</a>` : ""}
          <a class="nav-link" href="/search"><span>חיפוש</span><span aria-hidden="true" style="color:var(--rose-dark);">🔍</span></a>
          <a class="nav-link" href="/deals">הטבות</a>
          ${NFN ? `${mode.extraPagesEnabled() ? `<a class="nav-link" href="/jobs">דרושות</a><a class="nav-link" href="/stories">סיפורי השראה</a>` : ""}<a class="nav-link" href="/about">אודות</a>` : `<details class="sc-more sc-more-community">
            <summary class="nav-link nav-link-community">קהילה ▾${communityBadge}${arenaBadge}</summary>
            <div class="sc-more-menu">
              <a href="/community">👥 קהילת SheCan${communityBadge}</a>
              <a href="/stories">SheCan Stories</a>
              <a href="/arena">🥊 הזירה${arenaBadge}</a>
              <a href="/riddle">❓ החידה השבועית</a>
            </div>
          </details>
          <details class="sc-more">
            <summary class="nav-link">עוד ▾</summary>
            <div class="sc-more-menu">
              <a href="/influencers">${pluralName}</a>
              <a href="/jobs">💼 דרושות</a>
              <a href="/about">מי אנחנו</a>
            </div>
          </details>`}
        </nav>
        ${(NFN && !nfAccountsOn) ? "" : `<nav class="nav-side sc-nav-side" aria-label="חשבון">
          <a class="nav-link nav-link-cta sc-cta" href="/join"><span class="sc-cta-full">📣 פרסמי את העסק שלך</span><span class="sc-cta-short">📣 פרסמי עסק</span></a>
          <span class="sc-account-links">${rightFirst}${right}</span>
        </nav>`}
      </div>
      ${mobileMenuHtml}
    </header>` : ""}
    ${dealsTickerHtml()}
  </div>
  ${(opts.catBar && NFN) ? catBarHtml(d) : ""}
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
      <div>SheCan <span aria-hidden="true" style="color:var(--danger);">♥</span> הבית של העצמאיות בישראל</div>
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
.sc-h4 .sc-mobile-menu:not([hidden]){display:flex;flex-direction:column;position:absolute;top:calc(100% - 2px);left:22px;width:270px;max-height:calc(100vh - 140px);overflow:auto;background:#fff;border:2px solid #E6DDD5;border-radius:22px;box-shadow:0 14px 34px rgba(138,100,86,.18);padding:8px 14px 12px;z-index:60;}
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
  .sc-h4 .sc-mobile-menu:not([hidden]){left:10px;width:calc(100vw - 20px);max-width:300px;}
  .sc-h3-circles{gap:16px 6px;margin-top:22px;max-width:none;}
  .sc-h3-c{width:calc(33.33% - 6px);min-width:0;}
  .sc-h3-ring{width:70px;height:70px;border-width:3.5px;}
  .sc-h3-ring svg{width:30px;height:30px;}
  .sc-h3-clabel{font-size:14.5px;}
  .sc-h2-cats .cat-grid{grid-template-columns:repeat(3,1fr);gap:8px;}
  body:has(.sc-bn-home){padding-bottom:0;}
}

/* --- כותרת: לוגו + בס"ד בימין, מועדפים/אזור אישי/פרסום עסק בשמאל --- */
.sc-h4-inner{position:relative;display:flex;align-items:flex-start;justify-content:space-between;padding:8px 14px 4px;}
.sc-h4-brand{display:flex;flex-direction:column;align-items:flex-start;}
.sc-h4-brand .sc-bsd{font-size:13px;line-height:1.1;margin-bottom:2px;}
.sc-h4-logo{height:84px;width:auto;max-width:300px;object-fit:contain;display:block;}
/* לוגו מרובע (באנר עליון) - מוצג כפס קטן ורחב (חיתוך מרכזי), כדי שלא יתפוס את כל החלק העליון */
.sc-h4-logobox{position:relative;width:176px;height:60px;overflow:hidden;border-radius:12px;display:block;background:#F0E9E3;}
.sc-h4-logobox .sc-h4-logo{position:absolute;left:50%;top:50%;width:320px;height:320px;max-width:none;transform:translate(-50%,-50%);}
.sc-h4-nav{display:none;align-self:flex-start;align-items:center;gap:26px;padding-top:34px;}
.sc-h4-nav a{font-size:16px;font-weight:700;color:#7A5F55;padding:6px 2px;border-bottom:2px solid transparent;white-space:nowrap;}
.sc-h4-nav a:hover{border-bottom-color:#B08478;}
@media (min-width:900px){.sc-h4-nav{display:flex;}}
@media (max-width:1100px){.sc-h4-nav{gap:16px;}.sc-h4-nav a{font-size:15px;}}
.sc-h4-actions{display:flex;align-items:center;gap:8px;padding-top:30px;}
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
.page-with-sidebars .main-col{max-width:980px;margin-inline:auto;}
/* update168: מודעות חיצוניות - נקי, בלי מסגרת כבדה. מוסתרות במסכים צרים (שם העמודות הצדדיות קטנות) - שורת דף הבית כן מוצגת */
.sc-extad{position:relative;margin:0 0 14px;border-radius:12px;overflow:hidden;background:#fff;border:1px solid #f0e8e2;line-height:0;}
.sc-extad img,.sc-extad video{display:block;width:100%;height:auto;max-height:460px;object-fit:contain;}
.sc-extad-tag{position:absolute;top:4px;left:4px;font-size:10px;line-height:1.3;background:rgba(255,255,255,.85);color:#9a8b83;padding:0 6px;border-radius:6px;}
.sc-extad-home-wrap{max-width:none;margin:18px 0;padding:0;}
.sc-extad-home{margin:0 0 12px;}
.sc-extad-home img,.sc-extad-home video{max-height:340px;}
@media (max-width:960px){ .side-col .sc-extad-stack{display:none;} }
.sc-edge{display:none;}
.page-with-sidebars .sc-edge-right{order:0;}
.page-with-sidebars .sc-edge-left{order:4;}
@media (min-width:1200px){
  .sc-edge{display:block;flex:0 0 130px;width:130px;position:sticky;top:10px;align-self:flex-start;max-height:calc(100vh - 20px);overflow:hidden;}
  .sc-edge .sc-extad img,.sc-edge .sc-extad video{max-height:min(640px,calc(100vh - 40px));}
  .side-col .sc-extad-stack{display:none;}
}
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
.sc-h4-quote{position:relative;max-width:520px;margin:22px auto 0;padding:8px 28px 24px;display:grid;}
.sc-h4-quote::before,.sc-h4-quote::after{font-family:Georgia,serif;font-size:40px;line-height:.6;color:#E8D9D2;position:absolute;pointer-events:none;}
.sc-h4-quote::before{content:"\\201D";top:8px;right:0;}
.sc-h4-quote::after{content:"\\201C";bottom:10px;left:0;}
.sc-h4-q{grid-area:1/1;opacity:0;visibility:hidden;transition:opacity .9s ease,visibility .9s;text-align:center;}
.sc-h4-q.on{opacity:1;visibility:visible;}
.sc-h4-q blockquote{margin:0;}
.sc-h4-q p{margin:0;font-family:"Gveret Levin","Amatic SC","Heebo",sans-serif;font-size:20px;line-height:1.45;color:#9A8B85;font-weight:400;}
.sc-h4-q figcaption,.sc-h4-q>figcaption{display:flex;justify-content:flex-end;align-items:center;gap:6px;margin-top:8px;font-style:normal;font-size:13px;color:#A8978F;}
.sc-h4-q figcaption a{color:#A8978F;font-weight:500;}
.sc-h4-heart{font-size:17px;line-height:1;}
.sc-h4-q .weekly-tip-like{position:static;margin:0;padding:1px 9px;font-size:13px;}
@media (max-width:720px){
  .sc-h4-inner{padding:6px 10px 2px;}
  .sc-h4-logo{height:58px;max-width:170px;}
  .sc-h4-logobox{width:132px;height:46px;border-radius:10px;}
  .sc-h4-logobox .sc-h4-logo{width:240px;height:240px;}
  .sc-h4-actions{gap:6px;padding-top:20px;}
  .sc-h4-fav{width:34px;height:34px;}
  .sc-h4-my{width:34px;height:34px;padding:0;justify-content:center;}
  .sc-h4-mylabel{display:none;}
  .sc-h4-pub{height:34px;padding:0 11px;font-size:13px;}
  .sc-h3-menu{width:36px;height:36px;}
  .sc-h4 .sc-mobile-menu:not([hidden]){left:10px;width:calc(100vw - 20px);max-width:300px;}
  .sc-h4-search{margin-top:14px;}
  .sc-s-compact .sc-s-pill{border-radius:26px;flex-direction:column;align-items:stretch;}
  .sc-s-compact .sc-s-seg{border-left:0;padding:4px 14px;}
  .sc-s-compact .sc-s-seg-q{border-bottom:1px solid #eee;}
  .sc-s-compact .sc-s-gobtn-ico{width:calc(100% - 16px);height:44px;border-radius:999px;margin:4px 8px 8px;}
  .sc-h4-quote{padding:10px 20px 30px;margin-top:24px;}
  .sc-h4-q p{font-size:18px;}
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
  ["community", "קהילה"], ["arena", "זירה"], ["business", "עמודי עסקים"], ["about", "מי אנחנו / אודות"], ["other", "שאר העמודים"],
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
  const inner = a.link ? `<a href="${esc(a.link)}" target="_blank" rel="noopener sponsored">${media}</a>` : media;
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
    const nfCol = (list, cls) => `<div class="side-col ${cls}">${extAdsSideHtml(d, cls === "side-col-right" ? "right" : "left")}<div class="side-stack">${list.map(nfCard).join("")}</div></div>`;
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
    : `<div class="page-with-sidebars">${extAdsEdgeHtml(d, "right", !NF && session && session.role === "admin")}<div class="main-col">${flashHtml(query)}${body}</div>${sidebarColumnsHtml(d)}${extAdsEdgeHtml(d, "left", !NF && session && session.role === "admin")}</div>`;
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
<link href="https://fonts.googleapis.com/css2?family=Heebo:wght@200;300;400;500;600;700;800&family=Rubik:wght@500;600;700;800;900&family=Assistant:wght@400;500;600;700;800${NF ? "" : "&family=Gveret+Levin&family=Amatic+SC:wght@700"}&display=swap" rel="stylesheet" />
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
${nav(session, { home: !!home, catBar: !!catBar, noRail: !!noSidebars })}
${favScriptHtml}${NF ? "<script>window.SC_NO_CARD_MODAL=1;</script>" : ""}
<main id="main-content" tabindex="-1">
<div class="container${(!NF && !noSidebars) ? " sc-wide" : ""}">
${mainHtml}
</div>
</main>
${(!NF && !d.settings.driversAdDataUri && session && session.role === "admin") ? `<a class="sc-drv-ph" href="/admin">מקום פנוי למודעת הדרייברים (פס רחב על כל תחתית האתר, מומלץ 1600×160) - להעלאה בניהול. (רק את רואה את זה)</a>` : ""}
${(!NF && d.settings.driversAdDataUri) ? `<div class="sc-drv-ad"><${d.settings.driversAdLink ? `a href="${esc(d.settings.driversAdLink)}" target="_blank" rel="noopener sponsored"` : "div"}><img src="${esc(d.settings.driversAdDataUri)}" alt="מודעה - דרייברים" loading="lazy" /></${d.settings.driversAdLink ? "a" : "div"}></div>` : ""}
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

// ---- "Add to home screen" install banner ----
// Android/Chrome fires beforeinstallprompt and lets us trigger the native install UI directly.
// iOS Safari never fires that event (and has no programmatic install API), so there we show a
// one-time hint instead, explaining the manual "Share -> Add to Home Screen" steps.
(function(){
  // Shows again every 14 days after being dismissed (back to this per explicit request - an
  // earlier version of this showed only once ever, but that turned out to be too easy to miss
  // permanently, so it now reappears periodically until she actually installs the app).
  var DISMISS_KEY = "scInstallBannerDismissedAt";
  var DISMISS_DAYS = 14;
  function recentlyDismissed(){
    var raw = localStorage.getItem(DISMISS_KEY);
    if (!raw) return false;
    return (Date.now() - Number(raw)) < DISMISS_DAYS * 24 * 60 * 60 * 1000;
  }
  function isStandalone(){
    return window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  }
  function showBanner(html, onInstallClick){
    if (isStandalone() || recentlyDismissed()) return;
    var el = document.createElement("div");
    el.id = "scInstallBanner";
    el.className = "sc-bottom-banner";
    el.innerHTML = html;
    document.body.appendChild(el);
    scRestackBottomBanners();
    var closeBtn = el.querySelector("[data-sc-dismiss]");
    if (closeBtn) closeBtn.addEventListener("click", function(){
      localStorage.setItem(DISMISS_KEY, String(Date.now()));
      el.remove();
      scRestackBottomBanners();
    });
    var installBtn = el.querySelector("[data-sc-install]");
    if (installBtn && onInstallClick) installBtn.addEventListener("click", onInstallClick);
  }

  var deferredPrompt = null;
  window.addEventListener("beforeinstallprompt", function(e){
    e.preventDefault();
    deferredPrompt = e;
    showBanner(
      '<span><span class="sc-install-emoji">💗📲</span> אפשר להתקין את SheCan כאפליקציה על המסך הראשי שלך!</span>' +
      '<button type="button" data-sc-install class="btn-arena" style="padding:10px 24px;">התקנה</button>' +
      '<button type="button" data-sc-dismiss aria-label="סגירה" style="background:none;border:none;cursor:pointer;">✕</button>',
      function(){
        if (!deferredPrompt) return;
        deferredPrompt.prompt();
        deferredPrompt.userChoice.finally(function(){
          deferredPrompt = null;
          var el = document.getElementById("scInstallBanner");
          if (el) el.remove();
          scRestackBottomBanners();
        });
      }
    );
  });

  var isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
  if (isIos && !isStandalone()) {
    showBanner(
      '<span><span class="sc-install-emoji">💗📲</span> כדי להתקין את SheCan כאפליקציה: לחצי על כפתור השיתוף ⬆️ ואז "הוספה למסך הבית"</span>' +
      '<button type="button" data-sc-dismiss aria-label="סגירה" style="background:none;border:none;cursor:pointer;">✕</button>'
    );
  }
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
