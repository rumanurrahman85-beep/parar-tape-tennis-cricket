# পাড়ার টেপ টেনিস ক্রিকেট 🏏

3D Bangladeshi street-cricket solo game — playable browser build (offline zip)।

## খেলতে
1. Zip extract করে `index.html` খোলো, অথবা local server চালাও:
   `python -m http.server 8765` → http://localhost:8765
2. মাঠ/বল/কাঠিন্য বেছে **খেলো** → দাগ কাটা স্ক্রিনে অর্ডার দেখো → মাঠে নামো।
3. ব্যাটিং: বল আসার সময় timing ring হলুদে মিললে **J** (গ্রাউন্ড) / **K** (লফট) / **L** (ডিফেন্ড), **A/D** দিক।
4. দ্বিতীয় ইনিংসে বোলিং: 1–8 ডেলিভারি বেছে line ঠিক করে **Space**।

## যা আছে
- 8 deliveries (ফাস্ট, সুইং, স্পিন, ইয়র্কার, বাউন্সার, স্লোয়ার), timing grades
- 3 bot difficulties, logical bot batting/bowling (input পড়ে না)
- 6 venue config, brick stumps, fielders chase/catch, procedural audio
- House rules: প্রথম বল মাফ, ছয় মারলে আউট
- Bengali HUD, Daag Kata, scorecard result

## যা নেই (Not done)
LAN/Online multiplayer, Android APK, GitHub Pages deploy, self-hosted fonts,
Rapier physics, full rigged-animation characters। বিস্তারিত: CHECKLIST.md / docs/QA_REPORT.md

## Developing
- `core.js` pure logic, `game.js` Three.js client, `test-core.html` headless test।
- Core draft: Opus 5.6 (BansosGratis API) দিয়ে তৈরি, দেখো `docs/opus-core-draft.js`।
