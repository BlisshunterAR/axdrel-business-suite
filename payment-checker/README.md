# Axdrel Payment Checker

A separate, offline program for the owner's PC. It proves which payments that
staff booked in the CRM as **Bank transfer** really arrived on the bank
statement. It only reads: it never changes anything in the CRM.

No AI and no internet are used to read statements. Everything is plain code.

## Using the program

Double-click `AxdrelPaymentChecker.exe`. The program opens in its own window
(no browser, no command window). The first start takes a few seconds while
Windows unpacks it.

1. Sign in with your CRM username, password and 4-digit code. Only Admin
   accounts get in. The program then reads the CRM data (read-only).
2. **New check**: drop the statement PDFs in. Each one is verified to the cent.
3. Pick the period and press **Run check**.
4. **Results**: paid, something to check, in the CRM but not on the bank,
   on the bank but not in the CRM, and still to be paid. Click a row to see
   why, tick it off and add a note.
5. **Report (print / PDF)** or **Save Excel** for the person checking.

Bank transfers are matched to incoming SWIFT SNEP lines, card payments to the
card terminal "Settlement Entry" lines (by swipe date and amount).
Checks, ticks and notes are saved on the PC in
`%LOCALAPPDATA%\AxdrelPaymentChecker`. The CRM password is never stored.

The CRM is only ever called to log in, read `/api/state` and log out.

## Building the .exe

```
npm install
npm run build                 # dist-desktop/AxdrelPaymentChecker.exe (desktop app, own window)
```

The desktop app is an Electron window around the same program; electron-builder
makes one portable .exe. `npm run build:console` still makes the older version
that opens in the web browser with a command window.

## How a statement is read

1. **PDF to text data.** pdf.js (bundled, runs offline) takes every piece of
   text out of the PDF together with its position on the page.
2. **Text data to transactions.** The reader finds the column titles on each
   page and puts every piece of text in its column: dates, description, debit,
   credit, balance. Text it does not recognise stops the reader with an error
   naming the page and the text. It never guesses or skips.
3. **Proof.** The statement's own numbers must all agree, to the cent:
   - every line's balance = previous balance + credit − debit
   - the oldest line starts at the opening balance, the newest ends at the closing balance
   - all debits add up to the bank's debit total, all credits to the credit total
   - every date lies inside the statement period, and the page header is the same on every page

   One wrong digit, a missed line, an extra line or a debit read as a credit
   always breaks one of these. Only a statement that passes every check is used.

Money is kept in whole cents, so there are no rounding errors.

## Try it

```
npm install
node bin/read-statement.js "statement.pdf" out
```

This prints the checks and writes three files to `out/`:
`*.text.txt` (the raw text the program saw, page by page),
`*.transactions.csv` (opens in Excel) and `*.json`.

## Tests

`npm test` runs on made-up statements laid out like the real PDF, so no real
bank data is kept in this repository. Never commit real statements.
