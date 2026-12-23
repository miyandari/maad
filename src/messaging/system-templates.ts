/** Variables a sender can put in a manual message ({{name}}); filled in for every recipient. */
export const GENERAL_VARIABLES = [
  { key: 'firstName', label: 'نام گیرنده' },
  { key: 'lastName', label: 'نام خانوادگی گیرنده' },
  { key: 'fullName', label: 'نام و نام خانوادگی گیرنده' },
  { key: 'dormitoryName', label: 'نام خوابگاه' },
  { key: 'buildingName', label: 'نام ساختمان (برای دانشجویان)' },
  { key: 'roomNumber', label: 'شماره‌ی اتاق (برای دانشجویان)' },
  { key: 'senderName', label: 'نام فرستنده' },
  { key: 'date', label: 'تاریخ امروز (شمسی)' },
] as const;

/** Templates the system itself sends (automatic messages). The text is editable; the key and the variables are fixed. */
export const SYSTEM_TEMPLATES = [
  {
    key: 'STUDENT_LOGIN_OTP',
    name: 'کد ورود پیامکی دانشجو (خودکار)',
    body: 'کد ورود شما به سامانه ماد: {{code}}',
    variables: [
      { key: 'code', label: 'کد یک‌بارمصرف ورود' },
      { key: 'universityName', label: 'نام دانشگاه' },
    ],
  },
  {
    key: 'LATE_STUDENT',
    name: 'پیامک تأخیر غیرموجه دانشجو (خودکار)',
    body: 'دانشجوی گرامی {{studentName}}، دومین تأخیر غیرموجه شما در خوابگاه {{dormitoryName}} ثبت شده است. لطفاً ساعات مقرر ورود به خوابگاه را رعایت فرمایید. مدیریت خوابگاه',
    variables: [
      { key: 'studentName', label: 'نام و نام خانوادگی دانشجو' },
      { key: 'dormitoryName', label: 'نام خوابگاه' },
      { key: 'count', label: 'تعداد تأخیرهای غیرموجه در چرخه' },
      { key: 'date', label: 'تاریخ امروز (شمسی)' },
    ],
  },
  {
    key: 'LATE_GUARDIAN',
    name: 'پیامک تأخیر غیرموجه دانشجو به اولیا (خودکار)',
    body: 'اولیای محترم {{studentName}}، دانشجوی شما تاکنون {{count}} بار بدون عذر موجه با تأخیر وارد خوابگاه {{dormitoryName}} شده است. لطفاً در این‌باره با ایشان گفتگو فرمایید. مدیریت خوابگاه',
    variables: [
      { key: 'studentName', label: 'نام و نام خانوادگی دانشجو' },
      { key: 'dormitoryName', label: 'نام خوابگاه' },
      { key: 'count', label: 'تعداد تأخیرهای غیرموجه شمرده‌شده' },
      { key: 'date', label: 'تاریخ امروز (شمسی)' },
    ],
  },
] as const;

export type SystemTemplateKey = (typeof SYSTEM_TEMPLATES)[number]['key'];

/** Names used as {{name}} in `body` that are not in `allowed`. */
export function unknownVariables(body: string, allowed: readonly string[]): string[] {
  const bad = new Set<string>();
  for (const m of body.matchAll(/\{\{\s*(\w+)\s*\}\}/g)) if (!allowed.includes(m[1])) bad.add(m[1]);
  return [...bad];
}
