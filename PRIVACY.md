# Privacy Policy

**Tweet Growth Analyzer** is a Chrome extension that analyzes publicly visible Twitter/X profile data.

## Data Collection

- **No data is collected, stored, or transmitted** to any server.
- All analysis runs **entirely in your browser** (client-side only).
- No analytics, telemetry, or tracking of any kind.

## What the Extension Accesses

- Publicly visible tweet content, engagement metrics (likes, retweets, replies, views), and follower counts on the Twitter/X profile page you are currently viewing.
- This data is read directly from the page DOM — no Twitter/X API calls are made.

## Data Storage

- **Nothing is stored.** The extension does not use cookies, localStorage, IndexedDB, or any other persistence mechanism.
- Analysis results exist only in memory while the report overlay is open. Closing the report discards all data.

## Permissions

| Permission   | Why it's needed                                              |
| ------------ | ------------------------------------------------------------ |
| `activeTab`  | To access the current Twitter/X tab when you click "Analyze" |
| `scripting`  | To inject the scraping and report-rendering scripts          |

No background processes run. No data leaves your machine.

## Third-Party Services

This extension does **not** communicate with any external servers or third-party services.

## Contact

If you have questions about this privacy policy, open an issue on the [GitHub repository](https://github.com/gurpreetkaits/tweet-growth-analyzer).
