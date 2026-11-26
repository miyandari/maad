# استقرار «ماد» روی سرور Ubuntu 24.04

فرض‌ها: سرور Ubuntu 24.04 با ۴ هسته، ۸ گیگ RAM و ۸۰ گیگ NVMe؛ یک دامنه (مثلاً `mad.example.ir`) که رکورد A آن به IP سرور اشاره می‌کند؛ پروژه روی کامپیوتر شما آماده است.
فایل‌های آماده در پوشه‌ی `deploy/` هستند. همه‌ی دستورهای سرور را با کاربر `deploy` (دارای sudo) می‌زنیم؛ جایی که `sudo -u mad` آمده یعنی با کاربر سرویس برنامه.

> این راهنما روی سرور شما آزمایش نشده است. اگر در هر مرحله خطایی دیدید، متن کاملش را بفرستید.

## ۱) آماده‌سازی اولیه‌ی سرور

با `ssh root@IP` وارد شوید و:
```bash
apt update && apt -y upgrade
timedatectl set-timezone Asia/Tehran
adduser deploy
usermod -aG sudo deploy
apt -y install unzip fail2ban unattended-upgrades
```
کلید SSH را از ویندوز روی سرور بگذارید (در PowerShell؛ اگر کلید ندارید اول `ssh-keygen -t ed25519` بزنید):
```powershell
type $env:USERPROFILE\.ssh\id_ed25519.pub | ssh deploy@IP "mkdir -p ~/.ssh && cat >> ~/.ssh/authorized_keys && chmod 700 ~/.ssh && chmod 600 ~/.ssh/authorized_keys"
```
**قبل از بستن نشست root**، در یک پنجره‌ی دیگر امتحان کنید که `ssh deploy@IP` بدون رمز وارد می‌شود. بعد (با deploy):
```bash
echo -e "PasswordAuthentication no\nPermitRootLogin no" | sudo tee /etc/ssh/sshd_config.d/99-mad.conf
sudo systemctl reload ssh
sudo ufw allow OpenSSH && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw enable
```

## ۲) PostgreSQL 16
```bash
sudo apt -y install postgresql postgresql-contrib
sudo -u postgres psql -c "CREATE USER mad WITH PASSWORD 'رمز-قوی';"
sudo -u postgres psql -c "CREATE DATABASE mad OWNER mad;"
sudo cp deploy/postgres-mad.conf /etc/postgresql/16/main/conf.d/mad.conf   # تنظیم برای ۸ گیگ RAM
sudo systemctl restart postgresql
```
PostgreSQL به‌صورت پیش‌فرض فقط روی خود سرور گوش می‌دهد؛ همین‌طور بماند (پورت ۵۴۳۲ را در فایروال باز نکنید). اگر رمز دیتابیس نویسه‌های خاص دارد، در `DATABASE_URL` باید URL-encode شود؛ ساده‌تر است از حروف و عدد استفاده کنید.

## ۳) Node.js
همان نسخه‌ی اصلی‌ای را نصب کنید که روی کامپیوتر خودتان (`node -v`) دارید، ترجیحاً LTS (۲۰ یا ۲۲):
```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt -y install nodejs
node -v
```
اگر از سرور به nodesource دسترسی نبود: فایل `node-v22.x.x-linux-x64.tar.xz` را از nodejs.org روی کامپیوتر خودتان دانلود کنید، با `scp` به سرور بفرستید و با `sudo tar -xJf فایل -C /usr/local --strip-components=1` باز کنید.

## ۴) کاربر و پوشه‌ی برنامه
```bash
sudo adduser --system --group --home /opt/mad mad
sudo mkdir -p /opt/mad/app /opt/mad/uploads
sudo chown -R mad:mad /opt/mad
sudo chmod 751 /opt/mad          # کاربر deploy بتواند وارد /opt/mad/app شود (محتوای پوشه‌ی /opt/mad را نبیند)
sudo chmod 750 /opt/mad/uploads  # پیوست‌ها فقط برای کاربر mad
```

## ۵) فرستادن کد
**روش بسته (بدون نیاز به GitHub روی سرور):** در PowerShell داخل پوشه‌ی پروژه روی کامپیوتر خودتان (پوشه‌ی `prisma\migrations` حتماً باید داخلش باشد):
```powershell
tar --exclude=node_modules --exclude=dist --exclude=.env --exclude=certs -czf ..\mad.tar.gz .
scp ..\mad.tar.gz deploy@IP:/tmp/
```
روی سرور:
```bash
sudo -u mad tar -xzf /tmp/mad.tar.gz -C /opt/mad/app
ls /opt/mad/app/package.json   # باید وجود داشته باشد
```
پیام‌های `Ignoring unknown extended header keyword 'SCHILY.fflags'` هنگام باز کردن آرشیو بی‌ضرر است (تفاوت tar ویندوز و لینوکس).
(روش دیگر: `git clone` از repo خصوصی با deploy key، اگر از سرور به GitHub دسترسی دارید.)

## ۶) تنظیمات و ساخت
```bash
cd /opt/mad/app
sudo -u mad cp .env.production.example .env
sudo chmod 600 .env
# مقدارهای حساس را بدون تایپ در تاریخچه‌ی دستورها وارد می‌کنیم (موقع تایپ چیزی نشان داده نمی‌شود):
read -s -p "رمز دیتابیس (مرحله ۲): " DBP; echo
read -s -p "رمز اولیه‌ی مدیرکل (فقط حروف انگلیسی، عدد و _ -، حداقل ۱۲ نویسه): " SAP; echo
JWT=$(openssl rand -base64 48 | tr -d '\n')
sudo -u mad sed -i "s|CHANGE_ME_DB_PASSWORD|$DBP|; s|JWT_SECRET=\"CHANGE_ME\"|JWT_SECRET=\"$JWT\"|; s|SEED_ADMIN_PASSWORD=\"\"|SEED_ADMIN_PASSWORD=\"$SAP\"|" .env
unset DBP SAP JWT
sudo grep -E "^(NODE_ENV|PORT|HOST|TRUST_PROXY|SMS_PROVIDER)=" .env     # مقدارهای غیرحساس را ببینید
```
سپس نصب، ساخت و migration:
```bash
sudo -u mad npm ci
sudo -u mad npx prisma generate
sudo -u mad npm run build
sudo -u mad npx prisma migrate deploy     # در سرور همیشه deploy، نه migrate dev
# بررسی اینکه دیتابیس دقیقاً با schema.prisma برابر است (باید «SCHEMA OK» چاپ شود):
sudo -u mad bash -c 'set -a; . ./.env; set +a; npx prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --exit-code && echo SCHEMA OK'
sudo -u mad npm run seed                  # فقط بار اول: ساخت مدیرکل
sudo -u mad sed -i 's|^SEED_ADMIN_PASSWORD=.*|SEED_ADMIN_PASSWORD=""|' .env     # رمز اولیه را از فایل پاک کنید
```
اگر `npm ci` به‌خاطر دسترسی به اینترنت گیر کرد، آدرس آینه‌ی (mirror) npm را از پشتیبانی شرکت میزبان بگیرید و با `npm config set registry آدرس` تنظیم کنید. اگر آینه‌ای نیست، بگویید تا راه‌حل جایگزین بنویسم. فایل‌های `node_modules` ویندوز روی Ubuntu کار نمی‌کنند؛ نباید آپلود شوند.

## ۷) اجرا به‌صورت سرویس
```bash
sudo cp deploy/mad.service /etc/systemd/system/mad.service
sudo systemctl daemon-reload
sudo systemctl enable --now mad
sudo systemctl status mad
journalctl -u mad -n 50 --no-pager
```
باید در لاگ «Nest application successfully started» و اتصال به دیتابیس را ببینید.

## ۸) HTTPS با Caddy
```bash
sudo apt -y install debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update && sudo apt -y install caddy
sudo cp /opt/mad/app/deploy/Caddyfile /etc/caddy/Caddyfile
sudo nano /etc/caddy/Caddyfile      # دامنه‌ی واقعی را بگذارید
sudo systemctl reload caddy
```
Caddy گواهی Let's Encrypt را خودش می‌گیرد (به شرط اینکه DNS درست باشد، پورت‌های ۸۰ و ۴۴۳ باز باشند و سرور به Let's Encrypt دسترسی داشته باشد). اگر نصب Caddy یا گرفتن گواهی ممکن نبود، `deploy/nginx-mad.conf` را با nginx و یک گواهی خریداری‌شده یا certbot استفاده کنید.
آزمایش: `curl -I https://دامنه-شما/` و بعد باز کردن در مرورگر و ورود با `superadmin`.
وقتی چند روز HTTPS پایدار بود، در `.env` مقدار `HSTS="on"` را بگذارید و `sudo systemctl restart mad`.

## ۹) بکاپ (حتماً قبل از ورود داده‌ی واقعی)
```bash
sudo cp /opt/mad/app/deploy/backup.sh /opt/mad/backup.sh
sudo cp /opt/mad/app/deploy/update.sh /opt/mad/update.sh
sudo chmod +x /opt/mad/backup.sh /opt/mad/update.sh
echo "30 2 * * * root /opt/mad/backup.sh >> /var/log/mad-backup.log 2>&1" | sudo tee /etc/cron.d/mad-backup
sudo /opt/mad/backup.sh && ls -lh /var/backups/mad
```
هر شب ساعت ۲:۳۰ از دیتابیس و پوشه‌ی `uploads` نسخه گرفته و ۱۴ روز نگه می‌دارد. **یک نسخه از `/var/backups/mad` را بیرون از همین سرور نگه دارید** (خط REMOTE داخل اسکریپت، یا دانلود دوره‌ای روی کامپیوتر خودتان) و از پنل شرکت میزبان هم snapshot دوره‌ای بگیرید.
**بازیابی را یک‌بار آزمایش کنید**، نه روز حادثه:
```bash
sudo -u postgres createdb mad_test
sudo -u postgres pg_restore -d mad_test /var/backups/mad/db-تاریخ.dump
sudo -u postgres psql -d mad_test -c 'SELECT count(*) FROM "User";'
sudo -u postgres dropdb mad_test
```

## ۱۰) به‌روزرسانی‌های بعدی
نسخه‌ی جدید را مثل مرحله‌ی ۵ روی `/opt/mad/app` باز کنید (بدون پاک کردن `.env`؛ پوشه‌ی `prisma/migrations` کامل باشد)، بعد:
```bash
sudo /opt/mad/update.sh
```
این اسکریپت اول بکاپ می‌گیرد، سپس بیلد و migration و ری‌استارت انجام می‌دهد.

## ۱۱) بعد از راه‌اندازی
- رمز مدیرکل را عوض کنید؛ `FORCE_PASSWORD_CHANGE="on"` در نمونه‌ی production فعال است تا کاربران جدید رمز اولیه را عوض کنند.
- مختصات و شعاع هر خوابگاه را ثبت کنید (محدودیت جغرافیایی حضور فقط روی HTTPS کار می‌کند).
- وقتی آماده بودید `SMS_PROVIDER="kavenegar"` و کلید را بگذارید. تا آن موقع متن پیامک‌ها در لاگ (`journalctl -u mad`) نوشته می‌شود.
- نصب روی گوشی/تبلت: Chrome ← «نصب برنامه»، آدرس HTTPS دامنه.
- ‌هر چند ماه `sudo apt update && sudo apt upgrade` بزنید (به‌روزرسانی امنیتی خودکار هم فعال است).

## عیب‌یابی سریع
- **صفحه ۵۰۲ از Caddy:** سرویس بالا نیست؛ `journalctl -u mad -n 100`.
- **برنامه بالا نمی‌آید و می‌گوید JWT_SECRET:** باید حداقل ۳۲ نویسه باشد.
- **خطای اتصال به دیتابیس:** رمز یا نام کاربر در `DATABASE_URL` را با مرحله‌ی ۲ مقایسه کنید؛ `sudo systemctl status postgresql`.
- **IP کاربران در لاگ همیشه 127.0.0.1 است:** `TRUST_PROXY="1"` در `.env` نیست.
- **موقعیت مکانی در گوشی گرفته نمی‌شود:** آدرس باید `https://` باشد.
