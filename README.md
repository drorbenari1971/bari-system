# בריא · מערכת שיווק ואוטומציה לסושיאל

מערכת מקומית אחת (Node.js + React + SQLite) לניהול השיווק של "בריא": יצירת פוסטים עם Claude, יצירת תמונות, לוח תוכן ופרסום אוטומטי לפייסבוק ולאינסטגרם, אנליטיקס עם תובנות AI, תיבת תגובות מאוחדת, ניהול משימות, לידים מאינסטגרם (מסונכרנים מ-Airtable), וכספים ותזרים (הכנסות, הוצאות ורווחיות).

**הדגמה באתר:** https://drorbenari1971.github.io/bari-system/

ההדגמה רצה כולה בדפדפן, בנתונים לדוגמה, ואין בה שרת או חיבור לשירותים חיצוניים. GitHub Pages מגיש קבצים סטטיים בלבד, ולכן המערכת המלאה רצה רק מקומית. כדי לעדכן את ההדגמה אחרי שינוי, מריצים בתיקיית `frontend`:

```bash
npm run deploy:pages
```

## התקנה והפעלה

| קובץ | מה הוא עושה |
|---|---|
| `setup.bat` | פעם אחת: מתקין Node.js LTS (דרך winget) אם חסר, יוצר `backend\.env`, מריץ `npm install` לשרת ולממשק, מקים את בסיס הנתונים ובונה את הממשק |
| `start.bat` | הפעלה בלחיצה אחת: מריץ את השרת ופותח את http://localhost:4000 |
| `dev.bat` | מצב פיתוח: שרת עם הפעלה מחדש אוטומטית + ממשק עם hot-reload ב-http://localhost:5173 |

המערכת עובדת מיד גם **בלי מפתחות API** (מצב דמו): טקסטים ותמונות לדוגמה, פרסום בסימולציה ונתוני דמו. אפשר למחוק את נתוני הדמו מהסרגל הצדדי ("נקה נתוני דמו").

**גישה:** למערכת אין התחברות, ולכן היא פתוחה רק מהמחשב שעליו היא רצה. מכשירים אחרים ברשת ואתרים אחרים בדפדפן נחסמים.

## חיבור שירותים (`backend\.env`)

| משתנה | שימוש |
|---|---|
| `ANTHROPIC_API_KEY` | Claude: כתיבת פוסטים בעברית, תובנות אופטימיזציה והצעות תגובה. ברירת המחדל היא המודל `claude-opus-5-5` (ניתן לשנות ב-`CLAUDE_MODEL`) |
| `IMAGE_PROVIDER` | מי יוצר את תמונות הפוסטים: `claude` (ברירת המחדל כשאין מפתח OpenAI) או `openai`. עם `claude`, Claude מעצב גרפיקה ממותגת של "בריא": כותרת, טיפים, ציטוט או מבצע עם מחיר, בצבעי המותג ובלי צילום. המערכת מציירת אותה בשני הגדלים. לא צריך מפתח נוסף מעבר ל-`ANTHROPIC_API_KEY` |
| `OPENAI_API_KEY`, `IMAGE_MODEL` | צילומים מ-OpenAI (`gpt-image-1` או `dall-e-3`), כש-`IMAGE_PROVIDER=openai`. התמונות נחתכות לפיד 1:1 (1080×1080) ולסטורי 9:16 (1080×1920) |
| `META_PAGE_ID`, `META_PAGE_ACCESS_TOKEN` | פרסום לעמוד הפייסבוק, משיכת מדדים ותגובות ומענה לתגובות |
| `META_IG_USER_ID` | חשבון האינסטגרם העסקי שמחובר לעמוד |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | **נדרש לאינסטגרם**: אינסטגרם מוריד תמונות רק מכתובת ציבורית. בזמן הפרסום התמונות עולות ל-Cloudinary כ-JPEG, והמערכת עצמה לא נחשפת לאינטרנט. הערכים נמצאים בלוח הבקרה של Cloudinary |
| `AIRTABLE_TOKEN`, `AIRTABLE_BASE_ID`, `AIRTABLE_ACCOUNTS_TABLE`, `AIRTABLE_POSTS_TABLE` | לידים מאינסטגרם. מפתח גישה מ-airtable.com/create/tokens עם `data.records:read` ו-`data.records:write`, וגישה לבסיס הלידים בלבד. המזהים לקוחים מכתובת הטבלה ב-Airtable |
| `APIFY_TOKEN`, `APIFY_INSTAGRAM_RESULTS`, `APIFY_FACEBOOK_RESULTS`, `APIFY_MAX_USD_PER_RUN` | איסוף לידים אוטומטי כל 6 שעות לפי מילות החיפוש במסך הלידים. המפתח נמצא ב-console.apify.com, תחת Settings ← API & Integrations. כל איסוף עולה כסף ב-Apify |
| `GREEN_API_URL`, `GREEN_API_ID_INSTANCE`, `GREEN_API_TOKEN`, `EXPENSES_WHATSAPP_PHONE` | **חשבוניות הוצאה מווטסאפ.** כל תמונה או PDF שנשלחים מהטלפון למספר `EXPENSES_WHATSAPP_PHONE` נקראים על ידי Claude ונרשמים כהוצאה בעמוד כספים ותזרים, עם ספק, תאריך, סוג, סיווג, סכום, אמצעי תשלום ומספר חשבונית. הערכים נמצאים ב-console.green-api.com, בעמוד האינסטנס (apiUrl, idInstance, apiTokenInstance). בהגדרות האינסטנס צריך להפעיל את ההתראה על הודעות שנשלחות מהטלפון ולהשאיר את Webhook URL ריק: המערכת מושכת את ההודעות בעצמה, בלי כתובת ציבורית. צריך גם `ANTHROPIC_API_KEY` |
| `META_APP_SECRET`, `META_WEBHOOK_VERIFY_TOKEN` | Webhooks לתגובות בזמן אמת. לא בשימוש בהגדרה הרגילה, כי הם דורשים כתובת ציבורית למערכת, והמערכת עצמה אינה מוגנת בהתחברות. תגובות מגיעות בסנכרון השעתי או בלחיצה על "משוך תגובות חדשות" |

אחרי כל שינוי ב-`.env` צריך להפעיל מחדש את `start.bat`.

**הרשאות Meta שצריך לבקש לטוקן העמוד:** `pages_manage_posts`, `pages_read_engagement`, `pages_manage_engagement`, `pages_read_user_content`, `read_insights`, `instagram_basic`, `instagram_content_publish`, `instagram_manage_comments`, `instagram_manage_insights`.

## איך זה עובד

- **מחולל התוכן** בוחר מוצר וטון. Claude מחזיר JSON מובנה (כותרת, גוף, CTA, האשטגים ו-prompt לתמונה), והפוסט נשמר כטיוטה. אפשר לערוך אותו לפני האישור.
- **אישור ותזמון** מעביר את הפוסט לסטטוס `scheduled`. ‏cron מקומי (`node-cron`) בודק כל דקה ומפרסם דרך Graph API: פייסבוק (תמונה + טקסט), פיד אינסטגרם (1:1) וסטורי אינסטגרם (9:16). התוצאה נרשמת ביומן הפרסום של הפוסט.
- **סנכרון** רץ כל שעה, וגם בלחיצה על כפתור. הוא מושך מדדים (טווח הגעה, לייקים, תגובות ושיתופים) ותגובות. כל סנכרון נשמר כ-snapshot ב-`post_metrics`, כך שנשמרת היסטוריה.
- **תובנות AI** שולחות ל-Claude את מדדי 30 הפוסטים האחרונים ושומרות את ההמלצות בטבלת `insights`.
- **חשבוניות מווטסאפ** (`backend/services/whatsappExpenses.js`): המערכת מושכת מ-GREEN-API התראות על הודעות שנשלחו מהטלפון, ושומרת רק קבצים שנשלחו למספר החשבוניות. תמונות מיושרות ומוקטנות, ואז Claude קורא אותן. כל קובץ נשמר ב-`data/media/invoices` ונרשם בטבלת `expense_intake`. כך אותה הודעה לא נרשמת פעמיים, וחשבונית שכבר רשומה (אותו ספק ואותו מספר) מסומנת ככפולה. קריאה לא בטוחה נרשמת עם התג "לבדיקה" עד ששומרים את הרשומה ידנית. קובץ שלא נקרא מופיע בכרטיס "חשבוניות מווטסאפ" עם הסיבה ועם כפתור "לקרוא שוב". הודעות שנשלחו כשהשרת היה כבוי ממתינות ב-GREEN-API, ונקראות כשהשרת עולה.
- **צריך שהשרת יפעל** כדי שהפרסום המתוזמן יקרה. אם המחשב היה כבוי בזמן שנקבע, הפוסט יפורסם מיד כשהשרת יעלה שוב.

## מבנה

```
bari-system/
├─ setup.bat · start.bat · dev.bat
├─ backend/                 Express API (port 4000)
│  ├─ server.js             נקודת כניסה + הגשת הממשק הבנוי
│  ├─ db.js                 סכמת SQLite (node:sqlite) – data/bari.db
│  ├─ scheduler.js          cron: פרסום מתוזמן + סנכרון Meta
│  ├─ seed.js · init-db.js  נתוני דמו והקמת בסיס הנתונים
│  ├─ routes/               posts · tasks · analytics · engagement · webhooks
│  ├─ services/             claude.js · images.js · meta.js
│  └─ data/                 bari.db + media/ (התמונות שנוצרו)
└─ frontend/                React + Vite + Tailwind + Recharts (RTL)
   └─ src/pages/            Dashboard · ContentGenerator · CalendarPage · Analytics · Engagement · Tasks
```

> הערה: התיקייה נמצאת ב-OneDrive, ולכן OneDrive יסנכרן גם את `node_modules` ואת בסיס הנתונים. אם הסנכרון מאט את העבודה, אפשר להעביר את התיקייה למיקום מחוץ ל-OneDrive (למשל `C:\bari-system`). כל הנתיבים במערכת יחסיים, כך שהיא תמשיך לעבוד גם במיקום החדש.


## חיבור ל-Airtable – הוכחה שהחיבור עובד

ההדגמה ב-GitHub Pages היא אתר סטטי עם נתונים לדוגמה, בלי שרת ובלי טוקן. לכן כתוב בה "Airtable (לידים) לא מחובר". הטוקן לא נכנס להדגמה בכוונה, כי כל מי שנכנס לאתר ציבורי יכול לראות טוקן שנמצא בו.

במערכת המלאה, שרצה מקומית (`start.bat`), החיבור פעיל. מסך "לידים מהרשתות" קורא את הנתונים ישירות מבסיס הנתונים "בריא – מחקר אינסטגרם" ב-Airtable:

![מסך הלידים במערכת המקומית, מחובר ל-Airtable](docs/airtable-connected.jpg)

- **216 לידים** במסך, בדיוק כמספר הרשומות בטבלת "חשבונות" ב-Airtable.
- "סונכרן 19 בנוב׳, 19:13" והכפתור "סנכרן עכשיו": הנתונים נמשכים מ-Airtable בזמן אמת, ולא מקובץ סטטי.
- האיסוף האוטומטי מ-Apify רץ כל 6 שעות, והתוצאות נכתבות ל-Airtable.

### איך זה בנוי

- הקוד: `backend/services/airtable.js`. הוא קורא ל-Airtable REST API (`https://api.airtable.com/v0/{BASE_ID}/{TABLE}`) עם `Authorization: Bearer {AIRTABLE_TOKEN}`, ועובר בין עמודים של 100 רשומות בעזרת `offset`.
- החיבור דו-כיווני: שינוי של סטטוס פנייה בדאשבורד נכתב בחזרה ל-Airtable (`PATCH`).
- השדות ממופים לפי מזהה שדה (field ID), ולכן שינוי שם של עמודה ב-Airtable לא שובר את הסנכרון.
- הטוקן והמזהים נמצאים ב-`backend/.env`, שלא עולה לגיטהאב: `AIRTABLE_TOKEN`, `AIRTABLE_BASE_ID`, `AIRTABLE_ACCOUNTS_TABLE`, `AIRTABLE_POSTS_TABLE`
