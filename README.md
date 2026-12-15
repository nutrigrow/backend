# NutriGrow — Backend

Backend REST API NutriGrow, aplikasi pendukung pemantauan kesehatan dan gizi, edukasi, konsultasi ahli gizi, serta pencatatan pertumbuhan anak. Proyek Perangkat Lunak II, Teknik Informatika, Universitas Padjadjaran (2026/2027).

Frontend: https://github.com/nutrigrow/frontend

## Technology Stack

- Node.js, Express.js 5, JavaScript (CommonJS)
- PostgreSQL, Prisma ORM 7 dan PostgreSQL adapter
- Zod, JWT, bcryptjs, Passport.js / Google OAuth 2.0
- ONNX Runtime, Midtrans, Nodemailer
- Vitest dan Supertest

## Prasyarat

- Node.js 22 LTS (minimal 22.12 dalam seri 22), npm, dan Git
- PostgreSQL yang dapat diakses dari laptop
- Repository frontend NutriGrow untuk pengujian antarmuka

## 1. Instalasi

```bash
git clone https://github.com/nutrigrow/backend.git
cd backend
git switch main
npm ci
```

Jika repository sudah tersedia, cukup gunakan folder tersebut dan pastikan branch yang digunakan sesuai kebutuhan. Akses repository private memerlukan izin akun GitHub.

## 2. Konfigurasi environment

Buat file `.env` di root backend. Gunakan konfigurasi lokal berikut sebagai contoh dan ganti placeholder sesuai environment masing-masing.

```dotenv
NODE_ENV=development
PORT=5000
DATABASE_URL=postgresql://USER:PASSWORD@localhost:5432/nutrigrow_uas
DIRECT_URL=postgresql://USER:PASSWORD@localhost:5432/nutrigrow_uas
JWT_SECRET=YOUR_RANDOM_LOCAL_SECRET
FRONTEND_URL=http://localhost:5173
CORS_ORIGIN=http://localhost:5173
REQUIRE_EMAIL_VERIFICATION=false
MIDTRANS_IS_PRODUCTION=false
```

Buat JWT secret lokal dengan `openssl rand -hex 32`. Gunakan database khusus development atau UAS, bukan database production. Jika password database memuat karakter khusus, gunakan URL encoding pada connection string.

### Integrasi eksternal (opsional untuk pengujian dasar)

| Variabel | Keterangan |
| --- | --- |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Credentials Google OAuth development |
| `GOOGLE_CALLBACK_URL` | `http://localhost:5000/api/auth/google/callback` (daftarkan di Google Cloud Console) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Pengiriman email verifikasi dan reset password |
| `MIDTRANS_SERVER_KEY`, `MIDTRANS_CLIENT_KEY` | Credentials Midtrans sandbox |
| `PG_POOL_MAX` | Batas pool koneksi PostgreSQL (opsional) |

Jangan commit `.env` atau credentials asli. Fitur Google OAuth, pengiriman email, dan pembayaran memerlukan konfigurasi layanan terkait. `REQUIRE_EMAIL_VERIFICATION=false` mempermudah login akun demo lokal yang sudah tersedia, tetapi tidak melewati proses verifikasi pada registrasi akun baru.

## 3. Database dan migrasi

Buat database PostgreSQL baru bernama `nutrigrow_uas`, misalnya melalui pgAdmin atau `createdb` jika tersedia. Sesuaikan `DATABASE_URL` dan `DIRECT_URL` dengan database tersebut.

```bash
npm run prisma:generate
npx prisma validate
npx prisma migrate deploy
```

`prisma:generate` menghasilkan Prisma Client; `migrate deploy` menerapkan migrasi yang tersimpan di repository. Pastikan target database lokal benar sebelum migrasi atau seeding.

### Data contoh untuk UAS

Script berikut tersedia di source code backend:

```bash
node src/scripts/seed_bmi_standards.js
node src/scripts/seed_specialists.js
node src/scripts/seed_articles.js
```

Jalankan hanya pada database demo. Script BMI mengisi atau memperbarui data referensi BMI, script ahli gizi membuat/memperbarui data contoh ahli gizi, dan script artikel menambahkan artikel. Jangan menjalankan seed artikel berulang kali pada database yang sama karena dapat membuat duplikasi. Data seed adalah data contoh, bukan data pasien nyata atau rujukan klinis tervalidasi.

Siapkan akun dan data berikut sebelum ujian:

| Role / data | Kebutuhan |
| --- | --- |
| `USER` | Dua akun demo berbeda untuk menguji kepemilikan data |
| `ADMIN` | Satu akun demo administrator |
| `AHLI_GIZI` | Akun demo dan profil ahli gizi dari seed atau data tim |
| Health Log dan Growth Tracker | Profil anak, catatan kesehatan, dan pengukuran pertumbuhan contoh |
| Konsultasi dan Follow-up | Data booking serta tindak lanjut contoh |
| NutriShop dan Reward | Produk, transaksi/poin, dan hadiah contoh sesuai kebutuhan demo |

Untuk membuat akun lokal tanpa bergantung pada email, gunakan script seed demo yang sudah direview tim jika tersedia, atau Prisma Studio (`npx prisma studio`). Pada model `User`, isi nama, email dummy, role, `passwordHash` berupa hash bcrypt dari password demo, `isActive=true`, dan `emailVerifiedAt` jika diperlukan. Jangan memasukkan password plaintext ke kolom `passwordHash`. Profil ahli gizi harus memiliki relasi `ProfilAhliGizi` yang sesuai.

Contoh membuat hash password **khusus demo lokal** (ganti placeholder dengan password dummy pilihan tim):

```bash
node -e 'require("bcryptjs").hash(process.argv[1],10).then(console.log)' 'PASSWORD_DEMO_ANDA'
```

Bagikan kredensial akun demo kepada anggota dan penguji melalui kanal yang disepakati, bukan melalui README public. Gunakan data sintetis. Verifikasi juga data referensi pertumbuhan serta model ONNX tersedia jika dibutuhkan untuk demo.

## 4. Menjalankan backend

```bash
npm run dev
```

Backend berjalan pada `http://localhost:5000` jika menggunakan port default. Pastikan terminal menunjukkan database berhasil terhubung.

Health check:

```bash
curl http://localhost:5000/
curl http://localhost:5000/api/hello
```

Untuk menjalankan server tanpa nodemon:

```bash
npm start
```

## 5. Pengujian dan Quality Assurance

```bash
npm test
npm audit
npm audit --omit=dev
```

Menjalankan satu file pengujian:

```bash
npm test -- src/tests/api/healthLog.api.test.js
```

Watch mode:

```bash
npm run test:watch
```

Pengujian backend mencakup service, validator, dan HTTP API menggunakan Vitest/Supertest. Sebagian dependency menggunakan mock sehingga hasil test tidak menggantikan verifikasi integrasi database dan layanan eksternal. Smoke test terpisah dari konfigurasi test reguler pada source code awal.

## Struktur Project

```text
prisma/                 Schema dan migrasi database
src/
  app.js                Konfigurasi Express
  server.js             Startup dan shutdown server
  config/               Prisma dan Passport
  routes/               Routing REST API
  controllers/          HTTP request dan response
  services/             Business logic
  middlewares/          Authentication, authorization, error handling
  validators/           Validasi Zod
  tests/                Automated tests dan helpers
  scripts/              Seeding data contoh
  assets/models/        Model ONNX
  utils/                Fungsi pendukung
```

## Fitur dan Deployment

- Authentication, role-based access control, dan admin management
- Health Log, Growth Tracker dan AI screening
- Tele-Nutritionist dan Health Worker Follow-up
- Artikel edukasi, NutriShop, Gamification & Reward

Backend menggunakan Railway untuk deployment. Untuk UAS, jalankan aplikasi dengan environment lokal dan akun demo. Hasil AI screening bukan diagnosis medis.

## Troubleshooting

- Database tidak terhubung: periksa PostgreSQL, port, dan kedua database URL.
- Prisma Client belum tersedia: jalankan `npm run prisma:generate`.
- CORS error: pastikan origin frontend sesuai dengan `FRONTEND_URL` / `CORS_ORIGIN`.
- Login gagal: periksa akun aktif, hash password, dan aturan verifikasi email.
- Integrasi eksternal gagal: periksa konfigurasi sandbox atau development; jangan menggunakan credentials production untuk eksperimen.
