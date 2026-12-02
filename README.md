# Finance Hub

Your personal finance dashboard. It runs on your own laptop, and you sign in with an account that exists only on this computer.

## First-time setup (Windows)

1. **Install Node.js.** Go to https://nodejs.org, download the **LTS** version, and run the installer with the default options.
2. **Unzip this folder** somewhere permanent, for example `Documents\finance-hub-app`. Don't run it from inside the zip file.
3. **Double-click `start.bat`.** A black window opens and your browser goes to `http://localhost:5173`.
   - If Windows shows "Windows protected your PC", click **More info → Run anyway**. That message appears for any script downloaded from the internet.
   - If Windows Firewall asks about Node.js, you can click **Cancel**. The app only listens to your own computer and doesn't need network access.
4. **Create your account.** Pick a username and a password of at least 10 characters. Your browser can save the password for you.

## Everyday use

- Double-click `start.bat`, then sign in. **Keep the black window open** while you use the app. Closing it stops the app.
- You stay signed in for 14 days on this browser. **Sign out** is at the top right.
- To change your password, use **Your account** at the bottom of the dashboard.
- Tip: in Edge, open the ⋯ menu → **Apps → Install this site as an app** to give Finance Hub its own window and taskbar icon.

## Forgot your password

Close the app. In the app folder, click the address bar, type `cmd` and press Enter, then run:

```
node server.js reset-password
```

Type a new password, then start the app again. Your data isn't touched.

## Where your data lives

- `data\` holds your account (password stored as a salted scrypt hash, never in plain text), your sign-in sessions, your finance data, and your Plaid keys and bank connection tokens.
- `data\backups\` keeps one copy per day for the last 30 days.
- To move to a new computer, copy the whole folder, including `data\`.
- Don't share or upload the `data` folder. It holds the keys that let this app read your bank data.

## Security notes

- The app accepts connections only from this computer (`127.0.0.1`).
- After 5 wrong passwords, sign-in pauses for 30 seconds, and the pause doubles after each further miss.
- Anyone who can sign in to your Windows account can reach the files in `data\`. Use a Windows password or PIN, and turn on BitLocker / Device encryption (Settings → Privacy & security → Device encryption) if it's not already on.

## Linking your bank, card and investment accounts

Finance Hub links accounts through **Plaid**, the same service most finance apps use. You sign in to each bank in Plaid's own window, so this app never sees your bank passwords.

**One-time setup (about 5 minutes):**
1. Create a free account at https://dashboard.plaid.com/signup. If it asks about a plan, pick the free **Trial**. It allows 10 connected bank logins.
2. In the Plaid dashboard, open **Developers → Keys**. Copy your **client_id** and **Production secret**.
3. In Finance Hub, scroll to **Accounts → Link your accounts automatically**, paste both, choose **My real accounts**, and click **Save and continue**.

**Then link accounts:**
- **+ Bank or card** is for checking, savings and credit cards. It brings in balances and up to 2 years of transactions.
- **+ Investment account** is for brokerage, IRA and 401(k) accounts. It brings in balances.
- Bank sign-ins (Capital One, Chase and others) open in a **pop-up window**. If nothing appears, allow pop-ups for `localhost` in your browser.
- The first batch of transactions can take a few minutes to arrive. Press **Sync now** after a bit.
- Linked accounts sync automatically when you open the app (if it's been 4+ hours), or whenever you press **Sync now**.
- If a bank asks you to sign in again, its connection shows **Reconnect**.
- **Remove** disconnects a bank. Its accounts and past transactions stay as manual entries.
- To try it with fake data first, use your **Sandbox** secret, choose **Test data only**, and sign in with `user_good` / `pass_good`.

If you'd imported a CSV statement for a card before linking it, matching transactions are replaced by the linked ones, and any categories you set by hand are kept.

## Updating to a new version

Close the black Finance Hub window. Extract the new zip **into the same place**, choosing **Replace the files** when Windows asks. Your `data` folder isn't in the zip, so your account and data stay as they are.
