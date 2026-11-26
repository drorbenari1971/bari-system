// Anthropic Claude: Hebrew post copy, analytics insights and reply suggestions.
// Without ANTHROPIC_API_KEY every function returns a clearly-marked demo result.
import Anthropic from '@anthropic-ai/sdk';
import { env } from '../config.js';
import { PRODUCTS, TONES } from '../constants.js';

let client = null;
export const claudeConfigured = () => !!env('ANTHROPIC_API_KEY');
const getClient = () => (client ??= new Anthropic({ apiKey: env('ANTHROPIC_API_KEY') }));
const model = () => env('CLAUDE_MODEL', 'claude-opus-5-5');

const BRAND_SYSTEM = `אתה קופירייטר ואסטרטג סושיאל בכיר של המותג "בריא" – מותג פרימיום ישראלי למזון מסורתי ומזין:
ציר עצמות, ציר עוף, גהי (חמאה מזוקקת) וטאלו (שומן בקר).
קול המותג: חם, נקי, בטוח בעצמו, מבוסס ידע, בלי הגזמות. עברית טבעית ועכשווית, פנייה בגוף שני.
כללים מחייבים:
- אסור לטעון טענות רפואיות (ריפוי, מניעת מחלות, טיפול). מותר לדבר על מסורת, טעם, איכות חומרי גלם, שימושים במטבח ותחושת הזנה.
- אימוג'ים במידה (0–3 לפוסט).
- האשטגים בעברית ו/או באנגלית, ללא רווחים, עם #.`;

const POST_SCHEMA = {
  type: 'object',
  properties: {
    headline: { type: 'string', description: 'כותרת קצרה ומושכת בעברית' },
    body: { type: 'string', description: 'גוף הפוסט בעברית, 2–4 פסקאות קצרות' },
    cta: { type: 'string', description: 'קריאה לפעולה אחת בעברית' },
    hashtags: { type: 'array', items: { type: 'string' }, description: '5–8 האשטגים' },
    image_prompt: {
      type: 'string',
      description: 'English prompt for a photorealistic image generator. Premium wellness food photography, no text or logos in the image.',
    },
  },
  required: ['headline', 'body', 'cta', 'hashtags', 'image_prompt'],
  additionalProperties: false,
};

const INSIGHTS_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: 'משפט סיכום אחד בעברית על מצב הביצועים' },
    bullets: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'המלצה בכמה מילים' },
          detail: { type: 'string', description: 'הסבר קצר ומעשי מבוסס נתונים' },
        },
        required: ['title', 'detail'],
        additionalProperties: false,
      },
    },
  },
  required: ['summary', 'bullets'],
  additionalProperties: false,
};

const REPLY_SCHEMA = {
  type: 'object',
  properties: { reply: { type: 'string', description: 'תגובה קצרה וחמה בעברית בשם המותג' } },
  required: ['reply'],
  additionalProperties: false,
};

// One structured JSON call. Server-side refusal fallbacks are enabled; if the
// account/SDK rejects that beta, retry once as a plain request.
// prompt is text, or an array of content blocks (an image or PDF with text).
async function structured({ prompt, schema, effort = 'medium', maxTokens = 8000, system = BRAND_SYSTEM }) {
  const base = {
    model: model(),
    max_tokens: maxTokens,
    system,
    messages: [{ role: 'user', content: prompt }],
    output_config: { effort, format: { type: 'json_schema', schema } },
  };
  let res;
  try {
    res = await getClient().beta.messages.create({
      ...base,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    });
  } catch (err) {
    if (!(err instanceof Anthropic.BadRequestError)) throw err;
    res = await getClient().messages.create(base);
  }
  if (res.stop_reason === 'refusal') throw new Error('Claude סירב לבקשה. נסו לנסח אחרת.');
  if (res.stop_reason === 'max_tokens') throw new Error('התשובה של Claude נקטעה (max_tokens).');
  const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  return JSON.parse(text);
}

/**
 * imageStyle 'graphic': the image is a branded graphic Claude designs (see designGraphic), so
 * image_prompt is a short Hebrew design brief. 'photo': an English prompt for a photo generator.
 */
export async function generatePostCopy({ product, tone, notes, imageStyle = 'photo' }) {
  const p = PRODUCTS[product];
  const t = TONES[tone];
  if (!p || !t) throw new Error('מוצר או טון לא חוקיים');

  if (!claudeConfigured()) return { ...demoPost(product, tone), demo: true };

  const imageGuide = imageStyle === 'graphic'
    ? `ה-image_prompt (בעברית, למרות ההגדרה בסכמה) הוא הנחיה קצרה לעיצוב גרפי של הפוסט: איזה סוג גרפיקה מתאים (מבצע, טיפים, ציטוט או כותרת), מה המסר המרכזי שיופיע בה, ומחיר או הנחה אם יש. בלי צילום.`
    : `ה-image_prompt באנגלית צריך לתאר צילום אוכל פרימיום של ${p.en}, אור טבעי רך, פלטת ירוקים-מרווה ולבן, רקע מטבח נקי, בלי טקסט בתמונה.`;
  const prompt = `כתוב פוסט אחד לפייסבוק ולאינסטגרם.
מוצר: ${p.he}
טון: ${t.he} – ${t.guide}
${notes ? `דגשים מהצוות: ${notes}` : ''}
${imageGuide}`;
  return { ...(await structured({ prompt, schema: POST_SCHEMA })), demo: false };
}

const GRAPHIC_SCHEMA = {
  type: 'object',
  properties: {
    layout: { type: 'string', enum: ['headline', 'tips', 'quote', 'offer'], description: 'headline: כותרת ומשפט. tips: כותרת ו-2–4 טיפים ממוספרים. quote: משפט השראה. offer: מבצע עם מחיר או הנחה בעיגול' },
    palette: { type: 'string', enum: ['sage', 'cream', 'honey', 'forest'], description: 'sage: ירוק מרווה בהיר. cream: שמנת וזהב. honey: דבש חם (טוב למבצעים). forest: ירוק כהה ויוקרתי' },
    eyebrow: { type: 'string', description: 'תווית קצרה מעל הכותרת, עד 3 מילים (למשל "טיפ של בריא", "מבצע סוף שבוע"), או ריק' },
    headline: { type: 'string', description: 'הכותרת שעל התמונה, עד 8 מילים' },
    subline: { type: 'string', description: 'משפט משנה קצר, עד 14 מילים, או ריק' },
    items: { type: 'array', items: { type: 'string' }, description: 'רק ל-tips: 2–4 טיפים קצרים, עד 7 מילים כל אחד. אחרת רשימה ריקה' },
    badge: { type: 'string', description: 'רק ל-offer: המחיר או ההנחה, קצר מאוד (למשל "₪99", "20%"). אחרת ריק' },
    cta: { type: 'string', description: 'קריאה לפעולה קצרה, עד 4 מילים, או ריק' },
    showJar: { type: 'boolean', description: 'האם לצייר צנצנת של בריא (מתאים לכותרת ולמבצע, לא לטיפים)' },
  },
  required: ['layout', 'palette', 'eyebrow', 'headline', 'subline', 'items', 'badge', 'cta', 'showJar'],
  additionalProperties: false,
};

/**
 * A branded graphic for a post: layout, palette and the short texts on the image. Drawn by
 * services/graphicDesign.js. Without ANTHROPIC_API_KEY returns null.
 * @param {{ post: { product?: string, headline?: string, body?: string, cta?: string }, brief?: string }} args
 */
export async function designGraphic({ post, brief = '' }) {
  if (!claudeConfigured()) return null;
  const product = PRODUCTS[post.product]?.he ?? '';
  const prompt = `עצב גרפיקה לפוסט ברשתות של "בריא". הגרפיקה היא טקסט קצר על רקע ממותג, בלי צילום.
הטקסט על התמונה חייב להיות קצר מאוד: הקוראים רואים אותו שנייה אחת בגלילה. אל תעתיק את גוף הפוסט; זקק ממנו מסר אחד.
אל תמציא מחירים או הנחות שלא מופיעים בפוסט או בהנחיה.
${product ? `מוצר: ${product}\n` : ''}כותרת הפוסט: ${post.headline ?? ''}
גוף הפוסט: ${post.body ?? ''}
קריאה לפעולה: ${post.cta ?? ''}
${brief ? `הנחיה לעיצוב: ${brief}` : ''}`;
  return structured({ prompt, schema: GRAPHIC_SCHEMA, effort: 'low', maxTokens: 2000 });
}

export async function generateInsights(metricsRows) {
  if (!claudeConfigured()) return { ...demoInsights(), demo: true };
  const prompt = `להלן נתוני ביצועים של הפוסטים האחרונים של "בריא" (JSON). כל שורה: מוצר, טון, כותרת, תאריך פרסום, reach, likes, comments, shares, ושיעור מעורבות.
${JSON.stringify(metricsRows, null, 2)}

נתח את הנתונים והחזר 4–6 המלצות מעשיות בעברית: חידוד מסרים, אילו מוצרים/טונים עובדים, תזמון, פורמט, ו-CTA.
התבסס על הנתונים בפועל ואל תמציא מספרים.`;
  return { ...(await structured({ prompt, schema: INSIGHTS_SCHEMA, effort: 'high' })), demo: false };
}

export async function suggestReply({ comment, post }) {
  if (!claudeConfigured()) {
    return { reply: `תודה רבה ${comment.author || ''} 💚 שמחים שאת/ה איתנו! נשמח לעזור בכל שאלה – אפשר גם בהודעה פרטית.`.trim(), demo: true };
  }
  const prompt = `לקוח הגיב לפוסט של "בריא" ב-${comment.platform === 'instagram' ? 'אינסטגרם' : 'פייסבוק'}.
${post ? `כותרת הפוסט: ${post.headline}\nמוצר: ${PRODUCTS[post.product]?.he ?? ''}` : ''}
שם המגיב: ${comment.author}
התגובה: "${comment.message}"

נסח תגובה קצרה (1–3 משפטים), אישית וחמה. אם יש שאלה – ענה עליה בלי טענות רפואיות; אם צריך מידע אישי (הזמנה, משלוח) – הזמן להודעה פרטית.`;
  return { ...(await structured({ prompt, schema: REPLY_SCHEMA, effort: 'low', maxTokens: 2000 })), demo: false };
}

// ---------- lead classification (Apify collection) ----------

// The choices of the matching single-select fields in the Airtable leads base.
export const LEAD_CHOICES = {
  actorType: ['מתחרה ישיר', 'מטפל/ת או תזונה', 'בישול ביתי / קיטו-פליאו', 'מוצרי טיפוח מטאלו', 'עסק מזון / קמעונאי'],
  potential: ['לקוח עסקי (B2B)', 'שותף/ה להפניות', 'שיתוף תוכן', 'לקוח פרטי', 'לא רלוונטי'],
  priority: ['1 – גבוהה', '2 – בינונית', '3 – נמוכה'],
  contentType: ['חינוכי / הסבר', 'מכירה / מבצע', 'מתכון / הכנה', 'אישי / חוויה'],
};

const LEAD_SCHEMA = {
  type: 'object',
  properties: {
    actor_type: { type: 'string', enum: LEAD_CHOICES.actorType },
    potential: { type: 'string', enum: LEAD_CHOICES.potential },
    priority: { type: 'string', enum: LEAD_CHOICES.priority },
    approach: { type: 'string', description: 'איך לפנות: 1–2 משפטים מעשיים בעברית' },
    posts: {
      type: 'array',
      description: 'אותו סדר כמו הפוסטים בקלט',
      items: {
        type: 'object',
        properties: {
          summary: { type: 'string', description: 'תקציר של עד 8 מילים בעברית' },
          content_type: { type: 'string', enum: LEAD_CHOICES.contentType },
        },
        required: ['summary', 'content_type'],
        additionalProperties: false,
      },
    },
  },
  required: ['actor_type', 'potential', 'priority', 'approach', 'posts'],
  additionalProperties: false,
};

// Classifies one account found by the collection, the same way the existing leads were classified.
export async function classifyLead({ platform, handle, displayName, posts }) {
  const prompt = `חשבון ${platform} שפרסם על ציר עצמות, גהי או טאלו. סווג אותו כליד עבור "בריא".
שם החשבון: ${handle}${displayName ? ` (${displayName})` : ''}
הפוסטים (טקסט, לייקים, תגובות, תאריך):
${posts.map((p, i) => `${i + 1}. "${p.text.slice(0, 600)}" · ${p.likes} לייקים · ${p.comments} תגובות · ${p.date ?? ''}`).join('\n')}

- סוג שחקן: מי הם. מתחרה ישיר = מוכרים ציר עצמות, גהי או טאלו בעצמם.
- פוטנציאל: מה הם יכולים להיות עבור בריא.
- עדיפות: 1 = כדאי לפנות עכשיו (פעילים, רלוונטיים, קהל מתאים), 3 = נמוכה.
- איך לפנות: הצעה קונקרטית, וציין אם כדאי לבדוק קודם שהחשבון פעיל (פוסט ישן).
- לכל פוסט: תקציר קצר וסוג תוכן.`;
  return structured({ prompt, schema: LEAD_SCHEMA, effort: 'low', maxTokens: 4000 });
}

// ---------- expense invoices (sent on WhatsApp) ----------

export const EXPENSE_TYPES = ['חשמל', 'מים', 'מערכות טכנולוגיות', 'מנויים', 'חומרי גלם', 'שליחויות', 'אריזות', 'שכירות', 'שיווק ופרסום', 'שכר', 'אחר'];
export const EXPENSE_CLASSES = ['הוצאה שוטפת', 'ציוד / רכוש קבוע', 'הוצאה חד-פעמית'];

const expenseSchema = (types) => ({
  type: 'object',
  properties: {
    is_invoice: { type: 'boolean', description: 'האם זו חשבונית, קבלה או אישור תשלום על הוצאה' },
    supplier: { type: 'string', description: 'שם העסק שהנפיק את המסמך, כפי שמופיע בו (בלי ח.פ.)' },
    date: { type: 'string', description: 'תאריך המסמך, YYYY-MM-DD. ריק אם לא קריא' },
    expense_type: { type: 'string', enum: types },
    classification: { type: 'string', enum: EXPENSE_CLASSES },
    total: { type: 'number', description: 'הסכום הסופי לתשלום בש"ח כולל מע"מ. 0 אם לא קריא' },
    payment_method: { type: 'string', description: 'אמצעי התשלום אם מופיע במסמך, אחרת ריק' },
    invoice_number: { type: 'string', description: 'מספר החשבונית או הקבלה אם מופיע, אחרת ריק' },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'], description: 'ביטחון בסכום ובתאריך' },
    note: { type: 'string', description: 'משפט קצר אם משהו לא ברור (למשל: הסכום חתוך בצילום). אחרת ריק' },
  },
  required: ['is_invoice', 'supplier', 'date', 'expense_type', 'classification', 'total', 'payment_method', 'invoice_number', 'confidence', 'note'],
  additionalProperties: false,
});

const expenseSystem = () => `אתה מנהל החשבונות של "בריא", עסק קטן בקיסריה שמייצר ציר עצמות, ציר עוף, גהי וטאלו.
תקבל חשבונית, קבלה, פתק קופה או צילום מסך של אישור תשלום, לרוב כתמונה שצולמה בטלפון (לפעמים עקומה, מקומטת, בתאורה חלשה או בכתב יד), ותחלץ ממנה את פרטי ההוצאה.
- סכום: הסכום הסופי ששולם, כולל מע"מ ("סה"כ לתשלום"), לא סכום לפני מע"מ ולא שורה בודדת.
- תאריך: תאריך המסמך. תאריכים בישראל כתובים יום/חודש/שנה. אם השנה חסרה, השנה היא ${new Date().getFullYear()}. היום ${new Date().toISOString().slice(0, 10)}, ותאריך עתידי הוא כנראה טעות קריאה.
- סוג הוצאה: עצמות, עוף, בקר, שומן, חמאה, ירקות, תבלינים, מלח = "חומרי גלם". צנצנות, מכסים, מדבקות, קרטונים, שקיות = "אריזות". שליחים וחברות משלוחים = "שליחויות". תוכנות ואתרים = "מערכות טכנולוגיות", ואם זה חיוב חודשי קבוע = "מנויים". פרסום ממומן, דפוס ועיצוב = "שיווק ופרסום". אם שום סוג לא מתאים: "אחר".
- סיווג: "ציוד / רכוש קבוע" לציוד שמשמש שנים (סירים, מקרר, מכשיר ואקום). "הוצאה חד-פעמית" להוצאה שלא חוזרת. כל השאר "הוצאה שוטפת".
- אמצעי תשלום: רק אם כתוב במסמך (למשל "ויזה 4417", "העברה בנקאית", "מזומן", "ביט"). אל תנחש. אם יש הערה מהשולח, היא עדיפה.
- אם הסכום או התאריך לא קריאים או לא בטוחים: confidence = "low" והסבר ב-note.
- אם זה לא מסמך על הוצאה (תמונה של מוצר, צילום מסך אחר): is_invoice = false.`;

/**
 * Reads one invoice. file: { base64, mediaType } (image/jpeg, image/png, image/webp or application/pdf).
 * caption: what the owner wrote with the file, used as a hint.
 */
export async function extractExpense({ base64, mediaType, caption = '', types = EXPENSE_TYPES, known = [] }) {
  if (!claudeConfigured()) throw new Error('חסר מפתח Claude (ANTHROPIC_API_KEY) ב-backend/.env');
  const source = { type: 'base64', media_type: mediaType, data: base64 };
  const prompt = [
    mediaType === 'application/pdf' ? { type: 'document', source } : { type: 'image', source },
    { type: 'text', text: caption ? `הערה שכתבתי עם הקובץ: "${caption}"\nחלץ את פרטי ההוצאה.` : 'חלץ את פרטי ההוצאה.' },
  ];
  // The owner's own types and corrections come first: a supplier already recorded keeps its type.
  const allTypes = [...new Set([...types, 'אחר'])];
  const memory = known.length
    ? `\n\nכך סווגו ספקים קודמים (לפי התיקונים של בעל העסק). ספק שמופיע כאן מקבל את אותו סוג ואותו סיווג:\n${known.map((k) => `- ${k.supplier}: ${k.category} · ${k.subcategory || 'הוצאה שוטפת'}`).join('\n')}`
    : '';
  return structured({
    prompt, schema: expenseSchema(allTypes), effort: 'low', maxTokens: 2000,
    system: `${expenseSystem()}\n- סוגי ההוצאה האפשריים: ${allTypes.join(', ')}.${memory}`,
  });
}

// ---------- demo content (used when no API key is configured) ----------

function demoPost(product, tone) {
  const he = PRODUCTS[product].he;
  const bodies = {
    educational: `ידעתם ש${he} הוא אחד המזונות המסורתיים הוותיקים במטבח?\n\nאצלנו ב"בריא" מכינים אותו לאט, מחומרי גלם נקיים ובלי קיצורי דרך – בדיוק כמו פעם.\n\nטיפ: התחילו את הבוקר עם כוס חמה, או השתמשו בו כבסיס לתבשיל הבא שלכם.`,
    sales: `${he} של "בריא" חזר למלאי – ובכמות מוגבלת.\n\nבישול איטי, חומרי גלם נבחרים, צנצנת זכוכית ששומרת על הטעם.\n\nזה הזמן למלא את המקרר לשבוע מזין.`,
    storytelling: `בוקר של שישי. הבית עוד שקט, ובמטבח כבר עולה ריח שמזכיר את הבית של סבתא.\n\nככה נולד ה${he} שלנו – מתוך רצון להחזיר לשולחן את הדברים הפשוטים והאמיתיים.\n\nכי אוכל טוב מתחיל בסבלנות.`,
  };
  return {
    headline: { educational: `מה שצריך לדעת על ${he}`, sales: `${he} טרי – רק השבוע`, storytelling: `הסיפור שמאחורי ה${he}` }[tone],
    body: bodies[tone],
    cta: tone === 'sales' ? 'להזמנה – קישור בביו 🌿' : 'ספרו לנו בתגובות איך אתם משתמשים בו 💚',
    hashtags: ['#בריא', `#${he.replace(/\s/g, '')}`, '#אוכלמסורתי', '#בישולאיטי', '#מזוןאמיתי', '#wellness'],
    image_prompt: `Premium food photography of ${PRODUCTS[product].en} on a light marble kitchen counter, soft natural morning light, sage green linen, fresh herbs, minimal and clean composition, shallow depth of field, no text`,
  };
}

function demoInsights() {
  return {
    summary: 'תובנות לדוגמה (מצב דמו) – חברו מפתח Claude כדי לקבל ניתוח אמיתי של הנתונים שלכם.',
    bullets: [
      { title: 'הטון הסיפורי מוביל במעורבות', detail: 'פוסטים סיפוריים מקבלים יותר תגובות ושיתופים – כדאי להפוך אותם לעוגן שבועי קבוע.' },
      { title: 'לחדד CTA בפוסטים מכירתיים', detail: 'הנעה כללית ("קישור בביו") חלשה יותר; נסו CTA ספציפי עם תועלת ותאריך.' },
      { title: 'גהי וטאלו – להסביר שימוש', detail: 'מוצרים פחות מוכרים זקוקים לתוכן חינוכי עם מתכון קצר לפני מכירה.' },
      { title: 'תזמון', detail: 'פרסום בבוקר (07:00–09:00) ובחמישי בערב מראה טווח הגעה גבוה יותר.' },
    ],
  };
}
