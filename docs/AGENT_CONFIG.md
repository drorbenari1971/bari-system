# סוכן הוצאות מווטסאפ – הגדרות הסוכן (AGENT_CONFIG)

> נכון לקוד ב-26.11.2026. ערכי מפתחות, טוקנים ומספרי טלפון לא מופיעים כאן.

## 1. מודל ופרמטרים

| פרמטר | ערך בפועל | איפה |
|---|---|---|
| מודל | הערך של `CLAUDE_MODEL` ב-`.env`. כרגע `claude-opus-5-5`, וזו גם ברירת המחדל בקוד | `services/claude.js` → `model()` |
| `max_tokens` | `2000` | `extractExpense` |
| רמת מאמץ | `output_config.effort = 'low'` | `extractExpense` → `structured` |
| פורמט פלט | `output_config.format = { type: 'json_schema', schema }`, פלט JSON מובנה לפי סכמה | `structured` |
| `temperature` | לא ממומש (לא נשלח, ברירת המחדל של ה-API) | – |
| thinking | לא מוגדר במפורש (לא נשלח פרמטר `thinking`, רק `effort`) | – |
| Beta | `betas: ['server-side-fallback-2026-07-01']`, `fallbacks: 'default'`. אם ה-API דוחה את זה (BadRequest), נשלחת אותה בקשה בלי ה-beta | `structured` |
| SDK | `@anthropic-ai/sdk` ‏(^0.136.0) | `backend/package.json` |
| סיום חריג | `stop_reason = refusal` או `max_tokens` → שגיאה, והקובץ מסומן `failed` | `structured` |

## 2. הפרומפט, כפי שהוא בקוד

הפרומפט נבנה מכמה חלקים, וחלק מהם משתנים בכל קריאה:
- **ב-system:**
  - התאריך והשנה הנוכחיים.
  - רשימת סוגי ההוצאה: הסוגים המובנים, הסוגים שנוספו בטופס והסוגים שכבר בשימוש.
  - רשימה של עד 60 ספקים, כל אחד עם הסוג והסיווג האחרונים שלו.
- **ב-user:**
  - הקובץ עצמו.
  - ההערה שנכתבה עם הקובץ, אם יש.

### 2.1 קוד הפרומפט, הסכמה והקריאה (`backend/services/claude.js`, מילה במילה)

```js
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
```

### 2.2 מה נשלח בפועל

**system** = הטקסט של `expenseSystem()` שלמעלה, ואחריו:
```
- סוגי ההוצאה האפשריים: <רשימת הסוגים מופרדת בפסיקים>.
```
ואם יש ספקים קודמים, גם:
```

כך סווגו ספקים קודמים (לפי התיקונים של בעל העסק). ספק שמופיע כאן מקבל את אותו סוג ואותו סיווג:
- <ספק>: <סוג> · <סיווג>
- ...
```

**user** = מערך של שני בלוקים:
1. `{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } }` לתמונה, או `{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }` ל-PDF.
2. בלוק טקסט:
   - כשיש הערה: `הערה שכתבתי עם הקובץ: "<ההערה>"` ואחריה שורה `חלץ את פרטי ההוצאה.`
   - כשאין הערה: `חלץ את פרטי ההוצאה.`

### 2.3 מקור הסוגים והספקים (`backend/services/whatsappExpenses.js`)

```js
export function expenseContext() {
  const types = [...new Set([
    ...BUILT_IN_TYPES,
    ...db.prepare("SELECT name FROM finance_types WHERE kind = 'expense' ORDER BY id").all().map((r) => r.name),
    ...db.prepare("SELECT DISTINCT category FROM transactions WHERE kind = 'expense'").all().map((r) => r.category),
  ])];
  const known = db.prepare(`
    SELECT supplier, category, subcategory FROM transactions t
    WHERE kind = 'expense' AND supplier != '' AND is_demo = 0
      AND id = (SELECT id FROM transactions WHERE kind = 'expense' AND supplier = t.supplier ORDER BY updated_at DESC, id DESC LIMIT 1)
    ORDER BY updated_at DESC LIMIT 60
  `).all();
  return { types, known };
}
const BUILT_IN_TYPES = ['חשמל', 'מים', 'מערכות טכנולוגיות', 'מנויים', 'חומרי גלם', 'שליחויות', 'אריזות', 'שכירות', 'שיווק ופרסום', 'שכר', 'אחר'];
```

### 2.4 הקריאה ל-API (`backend/services/claude.js`)

```js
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
```

## 3. מבנה ה-JSON שהמודל מחזיר

```json
{
  "is_invoice": true,
  "supplier": "שם העסק שהנפיק את המסמך",
  "date": "YYYY-MM-DD",
  "expense_type": "אחד מסוגי ההוצאה שנשלחו",
  "classification": "הוצאה שוטפת | ציוד / רכוש קבוע | הוצאה חד-פעמית",
  "total": 0.0,
  "payment_method": "",
  "invoice_number": "",
  "confidence": "high | medium | low",
  "note": ""
}
```
כל השדות חובה, ואין שדות נוספים (`additionalProperties: false`). `expense_type` מוגבל ל-enum של הסוגים שנשלחו באותה קריאה.

## 4. כלים (קריאות חיצוניות)

### 4.1 GREEN-API
כתובת הבסיס: `{GREEN_API_URL}/waInstance{GREEN_API_ID_INSTANCE}/<method>/{GREEN_API_TOKEN}`

| Endpoint | מתודה | מה הוא עושה | קריאה / כתיבה |
|---|---|---|---|
| `receiveNotification?receiveTimeout=20` | GET | מושך את ההתראה הבאה מהתור | קריאה |
| `deleteNotification/<receiptId>` | DELETE | מוחק את ההתראה מהתור אחרי טיפול (תמיד, גם כשהיא סוננה) | כתיבה |
| `downloadFile` | POST `{ chatId, idMessage }` | קישור הורדה, כשהוא חסר בהודעה או לא עובד | קריאה |
| קישור ה-`downloadUrl` | GET | הורדת הקובץ | קריאה |
| `getStateInstance` | GET | האם החשבון מחובר | קריאה |
| `getSettings` | GET | האם `outgoingMessageWebhook = yes` והאם `webhookUrl` ריק | קריאה |

הקוד לא קורא ל-`getChatHistory` (ההיסטוריה שהוחזרה הייתה ריקה, והייבוא הוחלף בייבוא ZIP). הקוד גם לא משנה הגדרות ב-GREEN-API.

### 4.2 Claude API
`messages.create`, או `beta.messages.create` עם fallback. קריאה אחת לכל קובץ.

### 4.3 API מקומי (`backend/routes/finance.js`, בסיס `/api/finance`)

| נתיב | מתודה | שימוש |
|---|---|---|
| `/transactions` | GET | רשימת ההכנסות וההוצאות (כולל קבלות Morning לקריאה) |
| `/transactions` | POST | הוצאה או הכנסה ידנית |
| `/transactions/:id` | PUT | עריכה (מסירה את הסימון "לבדיקה" ומחשבת מחדש את 1/6) |
| `/transactions/:id` | DELETE | מחיקת רשומה |
| `/types` | GET / POST | סוגי הוצאה |
| `/shares` | GET / PUT | חלק עסקי לסוג (`{ category, numerator, denominator }`; ‏numerator 0 = הסרה) |
| `/whatsapp` | GET | סטטוס הסוכן: חיבור, אזהרות, קבצים שדורשים טיפול, מונים, משימת ייבוא |
| `/whatsapp/intake/:id/retry` | POST | לקרוא שוב קובץ שנכשל |
| `/whatsapp/intake/:id` | DELETE | הסרה מרשימת הקבצים שדורשים טיפול (סטטוס `dismissed`) |
| `/whatsapp/export` | POST (גוף ZIP, עד 500MB) | העלאת קובץ ייצוא, ותשובה עם השולחים ומספר הקבצים |
| `/whatsapp/export/import` | POST `{ uploadId, sender, since }` | ייבוא ברקע |
| `/demo` | DELETE | מחיקת נתוני דוגמה |

### 4.4 קבצים מקומיים

| נתיב | שימוש |
|---|---|
| `backend/data/bari.db` | מסד הנתונים (קריאה וכתיבה) |
| `backend/data/media/invoices/` | עותק של כל חשבונית (כתיבה). מוצג בממשק דרך `/media/invoices/...` |
| `backend/data/imports/` | קבצי ZIP שהועלו (כתיבה וקריאה) |

## 5. הכנת תמונה לפני Claude

- **ספרייה:** `sharp`.
- **עיבוד:** `rotate()` לפי EXIF, הקטנה ל-2400×2400 לכל היותר (`fit: inside`, בלי הגדלה), JPEG באיכות 88.
- **אם `sharp` נכשל:** קובץ JPEG, PNG או WEBP קטן מ-5MB נשלח כמו שהוא. אחרת: שגיאה.
- **PDF:** נשלח בלי עיבוד.
- **זיהוי סוג הקובץ:** לפי הבתים הראשונים (`%PDF`, JPEG, PNG, WEBP, HEIC), ולא לפי מה ש-WhatsApp דיווח.

## 6. סוגים, סיווגים וחלק עסקי

- **סוגים מובנים:** חשמל, מים, מערכות טכנולוגיות, מנויים, חומרי גלם, שליחויות, אריזות, שכירות, שיווק ופרסום, שכר, אחר.
- **סוגים שנוספו (טבלה `finance_types`):** ציוד / רכוש קבוע, גז, ספרות מקצועית, ארנונה.
- **סיווגים (קבועים בקוד):** הוצאה שוטפת, ציוד / רכוש קבוע, הוצאה חד-פעמית.
- **חלק עסקי (טבלה `expense_shares`):** ארנונה 1/6, חשמל 1/6, מים 1/6.

## 7. הגדרות `.env` (בלי ערכים)

| משתנה | שימוש |
|---|---|
| `ANTHROPIC_API_KEY` | מפתח Claude (חובה לקריאת חשבוניות) |
| `CLAUDE_MODEL` | המודל (ברירת מחדל `claude-opus-5-5`) |
| `GREEN_API_URL` | כתובת ה-API של האינסטנס (apiUrl) |
| `GREEN_API_ID_INSTANCE` | מזהה האינסטנס |
| `GREEN_API_TOKEN` | טוקן האינסטנס (apiTokenInstance) |
| `EXPENSES_WHATSAPP_PHONE` | המספר שאליו נשלחות החשבוניות. מקבל כל פורמט ומנורמל ל-972… |
| `PORT` | פורט השרת (4000) |
| `BARI_DATA_DIR` | תיקיית נתונים חלופית (משמש בבדיקות) |

**הגדרות נדרשות ב-GREEN-API (בקונסול, לא בקוד):**
- "קבל וובהוק על הודעות שנשלחו ממכשיר הפלאפון" = כן.
- "כתובת וובהוק" = ריק.

## 8. בדיקות

`backend/tests/whatsapp-expenses.test.js`: ‏16 בדיקות `node:test`, שבהן GREEN-API ו-Claude מוחלפים בתחליפים. נבדקו: סינון, קליטה של תמונה ו-PDF, כפילויות, הסימון "לבדיקה", כשלים וקריאה חוזרת, קישור הורדה חלופי, זיהוי סוג קובץ, ייבוא ZIP וייצוא חוזר, פורמטים של תאריכים, ייצוא בלי מדיה, העברת סוגים וספקים ל-Claude, וחלק עסקי 1/6.
הרצה: `cd backend && npm test`.
