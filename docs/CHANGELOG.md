# تاریخچه‌ی تغییرات ماد

> آخرین به‌روزرسانی: ۱۴۰۵/۰۹/۲۱  
> این فایل تغییراتی را ثبت می‌کند که از سورس، migrationها یا گزارش استقرار قابل اتکا هستند. برای وضعیت عملیاتی فعلی به [`PROJECT_STATUS.md`](./PROJECT_STATUS.md) مراجعه کنید.

## نسخه v5 — مستقر و تست‌شده در ۱۴۰۵/۰۹/۲۱

طبق گزارش مالک پروژه، بسته‌ی `mad-backend-changelog-v5.zip` روی سرور مستقر شد؛ build و migrationها موفق بودند، سرویس فعال شد و Health Check پاسخ HTTP 200 داد.

مهم‌ترین تغییرات migrationهای این نسخه:

- `20261209170000_shift_management_v2`
  - افزودن تنظیمات مرتبط با مدیریت نسخه‌ی جدید شیفت‌ها (از جمله `graceMinutes` در تنظیمات شیفت).
- `20261210120000_shift_work_operations`
  - افزودن ساختارهای مرتبط با عملیات و رسیدگی به کارکرد شیفت، از جمله تأیید اضافه‌کاری، رخدادهای شیفت و هدف کارکرد ماهانه.
- `20261210130000_dormitory_attendance_qr`
  - افزودن تنظیمات QR حضور و غیاب برای هر خوابگاه (`attendanceQrVersion` و `attendanceQrEnabled`).
- `20261211200000_student_degree_levels`
  - افزودن مقاطع تحصیلی تفکیک‌شده‌ی کارشناسی پیوسته، کارشناسی ناپیوسته و کارشناسی ارشد ناپیوسته؛ مقادیر قدیمی enum نیز حفظ شده‌اند.

## تاریخچه‌ی migrationهای پیش از v5

ترتیب migrationهای موجود در مخزن:

1. `20261107184212_init`
2. `20261108134717_init`
3. `20261109050538_phase2_changes`
4. `20261109120247_health_checks`
5. `20261109220639_shift_rules`
6. `20261114044012_new_roles`
7. `20261117173724_new_roles`
8. `20261118091217_model_rooms`
9. `20261118190328_request_merge`
10. `20261120034525_geofence_presence`
11. `20261120045844_new_role`
12. `20261121032244_messaging_templates`

نام migrationها به‌تنهایی شرح کامل تغییرات نسخه‌ای را مشخص نمی‌کند؛ برای جزئیات دقیق باید فایل `migration.sql` همان migration و تاریخچه‌ی تصمیم‌های محصول بررسی شود. از نسبت‌دادن شماره نسخه‌ی v1 تا v4 به این migrationها بدون سابقه‌ی release خودداری کنید.

## تغییرات بعد از v5

هنوز release بعدی در این سند ثبت نشده است. هر انتشار جدید باید با تاریخ، نام بسته/تگ، قابلیت‌ها، migrationهای جدید، نتیجه‌ی build و تست، و وضعیت استقرار ثبت شود.


## 2026-12-21 — Dormitory operations update (prepared locally; requires validation)

- Shared dormitory logbook visibility for attendants and dormitory supervisors within their own dormitory.
- Cyclic unexcused-late SMS flow: second record queues a student SMS; third queues a guardian SMS and closes the cycle.
- Central message-template administration extended with categories and active/inactive state; added student OTP and late-arrival automatic templates.
- Added attendance states for shift, excused absence and unexcused absence, with per-student short notes.
- Added partial-shift replacement by splitting the original future shift into original-worker and cover segments.
- Added per-dormitory concurrent-attendant shift setting.
- Improved attendant late-arrival candidate list and mobile safe-area spacing.
