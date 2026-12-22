# ZKE Manager (Zunkuft Enterprises)

Shop management app for a small retail business in Kenya. Built with Expo (React Native). All records are stored on the phone in SQLite, so it works without internet.

## What it does

- **Products**: photos, categories, colour/size variants, cost and selling price, low-stock alerts, barcode/SKU scanning, stock adjustments and counts
- **Sales**: quick sale, discounts, split payments, cash/M-Pesa/card/bank/credit, returns, refunds and cancellations
- **M-Pesa Till capture** (Android): payments are detected and filled into the sale. See below.
- **KRA eTIMS**: copy sale details, record the invoice number, see what is still not invoiced
- **Receipts**: WhatsApp, SMS, PDF, system print, Bluetooth thermal printer
- **Customers**: history, credit balances, reminders, statements, notes, birthdays, credit limits
- **Money**: expenses, daily cash-up, profit and loss
- **Suppliers**: purchases that add stock, amounts you owe
- **Orders**: custom or pre-ordered items with deposits
- **Extras**: photo catalogue, discount codes, loyalty points, VAT summary and CSV export, several shops
- **Security**: PIN, fingerprint, auto-lock, owner/manager/cashier roles

## Put it on an Android phone

You need a free account at expo.dev.

```sh
npm install
npx eas-cli login
npx eas-cli build -p android --profile preview
```

When the build finishes, open its link on the phone and install the APK.

For development: `npx expo start`. Checks: `npm test` and `npm run typecheck`.

## First run

Enter the business name and a PIN. Then add the logo, phone, address and M-Pesa Till under **More > Business name, logo and contacts**. These appear on receipts, invoices and statements. Colours are in `src/app/theme.ts`; the app icon is in `assets/`.

## M-Pesa Till capture

Works in the installed APK, not in Expo Go. No SMS permission is used.

1. Install the app, then open **More > M-Pesa capture > Open Notification access** and switch ZKE Manager on.
2. If Android says "Restricted setting" (usual for APKs on Android 13+): on the same screen tap **Open App info**, the three dots, **Allow restricted settings**, then repeat step 1.
3. Keep notifications on for your SMS app (sender MPESA) and the M-Pesa Business app, with message text visible.
4. If payments are missed after the phone has been idle, set ZKE Manager's battery use to **Unrestricted**.

The listener is in `modules/mpesa-listener`; its service and permission are declared in that module's `AndroidManifest.xml` and merged into the app at build time. The parser is `src/utils/mpesaParser.ts`.

A detected payment is not proof on its own: for large sales, check your M-Pesa statement.

## Download the APK

Every push to `zunkuft-enterprises` runs `.github/workflows/android-apk.yml`, which tests, builds and publishes the APK under **Releases**.

Until the repository has the secrets `KEYSTORE_BASE64` and `KEYSTORE_PASSWORD` (key alias `zke`), APKs are signed with React Native's public test key. Set a private key **before** real records go on a phone: changing keys later means uninstalling, which deletes them.

## Backup

**Backup file** (works now): More > Backup and restore > Save backup file. Send it somewhere off the phone, such as email or Google Drive. It includes photos.

**Cloud backup** (needs a one-time setup):

1. Create or unpause a project at supabase.com.
2. In its SQL editor, run `supabase/schema.sql` once.
3. Give the app the project URL and **publishable** key (never the secret key):
   - for builds, add to the `preview` profile in `eas.json`:
     `"env": { "EXPO_PUBLIC_SUPABASE_URL": "...", "EXPO_PUBLIC_SUPABASE_KEY": "..." }`
   - for local development, copy `.env.example` to `.env` and fill it in.
4. Build again, then create an account under Backup and restore.

Once signed in, the app uploads a copy when it has changed (about every 10 minutes while open, and when you leave it, if online). On a new phone, choose **I have a backup to restore** on the welcome screen.

This is backup, not live sync: two phones do not share one set of records.

## Bluetooth receipt printer

Install the free **RawBT** app, pair the printer in it, then tap **Bluetooth** on a receipt. Set 58 mm or 80 mm under More > Receipts, stock and loyalty.

## Not included yet

- M-Pesa STK push (Daraja). Prompt customers from the M-Pesa Business app or give them your Till number.
- Direct eTIMS transmission to KRA (needs KRA testing and certification). Invoices are issued in an official eTIMS tool.
- Live sync between devices.
- A hosted online store. You can add a link to one on receipts and the catalogue.

## Not yet tested on a real phone

The screens and records were exercised in a browser build. Camera scanning, photos, fingerprint, sharing, printing, and cloud backup against a live Supabase project still need a check on a device.

## Layout

`modules` Android M-Pesa listener · `src/domain` business rules (tested) · `src/db` schema and migrations · `src/screens` UI · `src/app` state and device features
