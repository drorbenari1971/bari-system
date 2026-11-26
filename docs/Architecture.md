# סוכן הוצאות מווטסאפ – ארכיטקטורה

> המסמך מתאר את מה שממומש בפועל ב-`bari-system`, נכון ל-26.11.2026.

## 1. רכיבים

| רכיב | קובץ | תפקיד |
|---|---|---|
| לולאת ההאזנה, הסינון, הקליטה והקריאה | `backend/services/whatsappExpenses.js` | polling ל-GREEN-API, סינון, הורדה, הכנת תמונה, קריאה ל-Claude, רישום, סטטוס |
| ייבוא מקובץ ייצוא | `backend/services/whatsappExport.js` | קריאת ZIP ו-`_chat.txt`/`chat.txt`, שיוך קובץ לשולח ולתאריך, משימת ייבוא ברקע |
| הקריאה ל-Claude | `backend/services/claude.js` (`extractExpense`, `structured`) | פרומפט, סכמת JSON, קריאה ל-API |
| חוקי ההוצאות | `backend/financeStore.js` | ולידציה, כפילויות, חלק עסקי (1/6), שמירה |
| API | `backend/routes/finance.js` | `/api/finance/...` לעמוד "כספים ותזרים" |
| מסד נתונים | `backend/db.js` | הטבלאות `transactions`, `expense_intake`, `finance_types`, `expense_shares` |
| הפעלה | `backend/server.js` | `startWhatsappExpenses()` בעליית השרת |
| ממשק | `frontend/src/pages/Finance.jsx` | הכרטיס "חשבוניות מווטסאפ", טבלת הרשומות, הכרטיס "הוצאות משותפות עם הבית" |
| הרצה | `start.bat` | עוצר שרת ישן על הפורטים 4000 ו-4100, בונה את הממשק אם יש בו שינוי, ומריץ `node server.js` |

## 2. טריגר

- **Polling, לא Webhook.** המערכת מקומית ואין לה כתובת ציבורית, ולכן השרת מושך התראות מ-GREEN-API.
- **לולאה רציפה:** `GET receiveNotification?receiveTimeout=20`. אם אין התראה, GREEN-API מחזיק את הבקשה עד 20 שניות ומחזיר `null`, והבקשה הבאה יוצאת מיד. לכל בקשה יש timeout של 45 שניות.
- **שגיאה:** המתנה של 30 שניות ונסיון חוזר.
- **בדיקת חשבון:** בהפעלה ואחר כך כל 30 דקות (`getStateInstance`, `getSettings`).
- **ייבוא ZIP:** מופעל ידנית מהממשק. רץ ברקע, קובץ אחר קובץ.
- **תנאי הפעלה:** הלולאה עולה רק אם ב-`.env` מוגדרים `GREEN_API_ID_INSTANCE`, `GREEN_API_TOKEN` ו-`EXPENSES_WHATSAPP_PHONE`.

## 3. מה עושים עם הפלט

ה-JSON מ-Claude עובר את השלבים הבאים:
1. **שמירה גולמית:** נשמר כמו שהוא ב-`expense_intake.extracted`, לתיעוד ולתצוגה.
2. **בדיקת סוג:** אם `is_invoice = false`, הסטטוס הוא `not_invoice` ולא נרשמת הוצאה.
3. **ולידציה:** הנתונים עוברים ב-`parseTransaction`. בודקים תאריך אמיתי וסכום גדול מאפס, ושדות טקסט מקוצרים ל-60 תווים. אם נכשל: `failed`.
4. **כפילות:** `findSameExpense` מחפש לפי ספק ומספר חשבונית, או לפי ספק, תאריך וסכום. אם נמצאה: `duplicate`.
5. **חלק עסקי:** `withShare` בודק אם לסוג מוגדר חלק ב-`expense_shares`. אם כן, `full_amount_agorot` מקבל את סכום החשבונית ו-`amount_agorot` את החלק העסקי (מעוגל לאגורה).
6. **רישום:** `insertTransaction` עם `source = 'whatsapp'` וקישור לתמונה. `needs_review = 1` אם `confidence = low` או שהתאריך עתידי.
7. **הצגה:** עמוד "כספים ותזרים" קורא את `GET /api/finance/transactions`. הסיכומים והגרפים מחושבים מ-`amount_agorot`, כלומר מהחלק העסקי בלבד.

## 4. תרשים זרימה של המערכת

```mermaid
flowchart LR
  A["בעל העסק<br/>ווטסאפ ביזנס בטלפון"] -->|"תמונה / PDF<br/>לצ'אט הנהלת חשבונות"| B["שרתי WhatsApp"]
  B --> C["GREEN-API<br/>מכשיר מקושר"]
  C -->|"התראה outgoingMessageReceived<br/>בתור"| Q[("תור התראות<br/>GREEN-API")]

  subgraph PC["המחשב של העסק – bari-system (Node.js, localhost:4000)"]
    P["whatsappExpenses.js<br/>לולאת polling"]
    F{"סינון:<br/>נשלח מהטלפון?<br/>למספר הייעודי?<br/>תמונה או מסמך?"}
    I[("expense_intake<br/>message_id ייחודי")]
    D["הורדת קובץ<br/>+ שמירה ב-media/invoices"]
    S["הכנת תמונה (sharp)<br/>יישור, 2400px, JPEG"]
    X["claude.js<br/>extractExpense"]
    V["financeStore.js<br/>ולידציה, כפילות, 1/6"]
    T[("transactions")]
    SH[("expense_shares<br/>finance_types")]
    API["routes/finance.js<br/>/api/finance/*"]
    UI["Finance.jsx<br/>כספים ותזרים"]
    Z["whatsappExport.js<br/>ייבוא ZIP"]
  end

  Q -->|"receiveNotification<br/>long-poll 20 שנ'"| P
  P --> F
  F -->|"לא"| DEL["deleteNotification"]
  F -->|"כן"| I --> D --> S --> X
  X <-->|"Messages API<br/>JSON מובנה"| CL["Claude API<br/>Anthropic"]
  X --> V
  SH --> V
  T -->|"ספקים וסוגים קודמים"| X
  V --> T
  P --> DEL
  T --> API --> UI
  UI -->|"העלאת ZIP"| Z --> I
  UI -->|"עריכה / סוגים / 1/6"| API --> SH
```

## 5. תרשים רצף: חשבונית אחת

```mermaid
sequenceDiagram
  autonumber
  actor U as בעל העסק
  participant WA as WhatsApp
  participant G as GREEN-API
  participant S as שרת bari-system
  participant DB as SQLite
  participant C as Claude API
  participant UI as כספים ותזרים

  U->>WA: שולח צילום חשבונית לצ'אט הנהלת החשבונות
  WA->>G: סנכרון למכשיר המקושר
  G->>G: יוצר התראה outgoingMessageReceived בתור
  loop כל הזמן (long-poll 20 שנ')
    S->>G: GET receiveNotification
  end
  G-->>S: ההתראה (chatId, idMessage, fileMessageData)
  S->>S: סינון: יוצא? מספר ייעודי? תמונה/מסמך?
  S->>DB: INSERT OR IGNORE expense_intake(message_id)
  alt כבר טופלה
    S->>G: DELETE deleteNotification
  else חדשה
    S->>G: הורדת הקובץ (downloadUrl, או downloadFile)
    S->>DB: שמירת נתיב הקובץ
    S->>S: הכנת תמונה (יישור, הקטנה, JPEG)
    S->>DB: סוגי הוצאה + ספקים קודמים
    S->>C: messages.create (תמונה/PDF + פרומפט + סכמת JSON)
    C-->>S: JSON: ספק, תאריך, סוג, סיווג, סכום, תשלום, מספר, ביטחון
    S->>DB: expense_intake.extracted
    S->>S: ולידציה, בדיקת כפילות, חלק עסקי (1/6)
    S->>DB: INSERT transactions (source=whatsapp)
    S->>DB: expense_intake.status = added / review / duplicate / failed
    S->>G: DELETE deleteNotification
  end
  UI->>S: GET /api/finance/transactions (בטעינת העמוד)
  S-->>UI: ההוצאה החדשה
  UI->>S: GET /api/finance/whatsapp (כל 30 שנ')
  S-->>UI: סטטוס חיבור + קבצים שדורשים טיפול
```

## 6. מצבי קליטה (`expense_intake.status`)

| סטטוס | משמעות |
|---|---|
| `pending` | בטיפול |
| `added` | נרשמה הוצאה |
| `review` | נרשמה הוצאה עם הסימון "לבדיקה" |
| `duplicate` | החשבונית כבר רשומה |
| `not_invoice` | הקובץ אינו חשבונית |
| `failed` | לא נקרא (סיבה ב-`error`) |
| `dismissed` | הוסר מהרשימה בידי המשתמש |
