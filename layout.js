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
const DEFAULT_SITE_LOGO = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAA+gAAAFyCAYAAABmwfDoAAEAAElEQVR42uzde5xdVXk38N/zrLX3OTO5kQCRIIpaEU28VKP17sR6o4pAMtkjkEmiaCfVylsrtZAL7tlKgGopVazKVIWQhMscSABRqVLN1Ls1bVUYLgp4JRouuc+cs/da63n/OGfCgIBckjNnZp7vp37EQsjk7HXWXs9az3oeQCmllFJKKaWUUkoppZRSSimllFJKKaWUUkoppZRSSimllFJKKaWUUkoppZRSSimllFJKKaWUUkoppZRSSimllFJKKaWUUkoppZRSSimlHor0I1BjMe7SJIma+RseOXOmrOjrK/SjV0oppZRSSimllFJKKaWUUkpBT9BVyzgzSWa0TacP+NyJEB/0MWgjRlG4nWsv2/S5FOAMCPoUlFJKKaWUUq3G6keg0NwNISlH/tDpbdPPrZkCRAc3PhcApcjigXzPHgCfQ0cHY2BAA3SllFJKKaWUBuhKwRi3Z2g4zwsXQOCDvCcgeWFICL/VD14ppZRSSimlAbpSozjvKY44BhAIxAf5BF0AEAli/eSVUkoppZRSrYz1I1BKKaWUUkoppTRAV0oppZRSSimllAboSimllFJKKaWUBuhKKaWUUkoppZTSAF0ppZRSSimllNIAXSmllFJKKaWUUhqgK6WUUkoppZRSGqArpZRSSimllFJKA3SllFJKKaWUUkoDdKWUUkoppZRSSmmArpRSSimllFJKaYCulFJKKaWUUkopDdCVUkoppZRSSikN0JVSSimllFJKKaUBulJKKaWUUkoppQG6UkoppZRSSimlNEBXSimllFJKKaU0QFdKKaWUUkoppZQG6EoppZRSSimllAboSimllFJKKaWU0gBdKaWUUkoppZTSAF0ppZRSSimllFIaoCullFJKKaWUUhqgK6WUUkoppZRSSgN0pZRSSimllFJKA3SllFJKKaWUUkppgK6UUkoppZRSSmmArpRSSimllFJKKQ3QlVJKKaWUUkopDdCVUkoppZRSSimlAbpSSimllFJKKaUBulJKKaWUUkoppTRAV0oppZRSSimlNEBXSimllFJKKaWUBuhKKaWUUkoppZQG6EoppZRSSimllNIAXSmllFJKKaWU0gBdKaWUUkoppZRSGqArpZRSSimllFIaoCullFJKKaWUUkoDdKWUUkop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";
const NF_AMATIC_FONT_CSS = "@font-face{font-family:'Amatic SC';font-style:normal;font-weight:400;font-display:swap;src:url(data:font/woff2;base64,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) format('woff2');unicode-range:U+0590-05FF,U+200C-2010,U+20AA,U+25CC,U+FB1D-FB4F;}";
const DEFAULT_SITE_LOGO_M = "data:image/png;base64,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";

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
