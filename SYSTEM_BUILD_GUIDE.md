# School Van Tracking App: Complete Development Guide

React Native + Node.js + Google Maps + NFC. Parents aur driver dono ke liye. Play Store, App Store aur APK teeno tareeqon ke saath.

## 1. App ka overview

**Do apps ya ek app?** Behtar yeh hai ke ek hi app ho jis mein login ke baad role (Parent ya Driver) ke hisaab se screens dikhein. Ek codebase, ek publish, kam kaam.

**Driver ke features:**
- Login, Start Trip / End Trip
- Background mein live GPS location bhejna
- NFC se bachay ka chip tap karna (chadha / utra)
- Emergency / delay message bhejna

**Parent ke features:**
- Login, bachay ki van ka live map
- Area ka naam ("Gulshan-e-Iqbal ke paas")
- Push notifications: trip shuru, van qareeb hai, bachay chadha, bachay utra, trip khatam
- ETA (kitni dair mein pohnchegi)
- Trip history

**Admin (optional, baad mein):** Bachay, parents, driver aur vans manage karne ka chhota web panel.

## 2. Best tech stack

| Hissa | Technology | Wajah |
|---|---|---|
| Mobile app | React Native + Expo (development build + EAS) + TypeScript | Android aur iOS ek codebase se, build aur publish aasan |
| Maps | react-native-maps (Google Maps) | Native map, mobile par map loading free |
| Location (background) | expo-location + foreground service (free) | Zyada tar zarooratein poori karta hai |
| NFC | react-native-nfc-manager | Sab se mashhoor, Android aur iOS dono |
| Backend | Node.js + TypeScript + Fastify | Tez aur halka, built-in input validation (DECISIONS.md D-001) |
| Live updates | Socket.io | Location parents tak foran pohnchane ke liye |
| Database | PostgreSQL (PostGIS optional) + Drizzle ORM | Users, bachay, trips, location history (DECISIONS.md D-002) |
| Cache | Redis | Van ki latest location tez dene ke liye |
| Auth | MVP: phone number + admin ka diya hua ek-baar wala code (koi SMS nahi, koi self-signup nahi) + server ka apna JWT (role ke saath). Baad mein (schools ke paisay dene par): Firebase phone OTP | Pilot mein kharcha zero; sirf admin ke pre-registered numbers login kar sakte hain (DECISIONS.md D-003 amendment, D-011) |
| Notifications | Firebase Cloud Messaging (FCM) | Free, Android aur iOS dono |
| Hosting | Railway (server + PostgreSQL + Redis, hamesha chalta hua); admin web panel Vercel par (DECISIONS.md D-013) | Mahana kharcha Railway ki current pricing page se confirm karein (guide ka $5-10 sirf andaza hai) |
| Build / release | EAS Build + EAS Submit | Cloud mein APK/AAB/IPA banata hai, Mac ki zaroorat nahi (build ke liye) |
| Monitoring | Sentry (free tier) | Crashes pakadne ke liye |

**Note:** Background location ke liye ek paid library (Transistorsoft background-geolocation) bhi hai jo sab se reliable hai, lekin Android release ke liye license lagta hai. Shuru mein expo-location kaafi hai.

## 3. System architecture

1. Driver ki app "Start Trip" dabati hai aur har 5-10 second mein location Node.js server ko bhejti hai (HTTPS ya WebSocket).
2. Server location ko Redis mein latest position ke taur par rakhta hai aur PostgreSQL mein history save karta hai.
3. Server Socket.io ke zariye us van ke parents ko live location push karta hai.
4. Parent ki app map par van ka marker move karti hai.
5. Server har ~60 second mein (ya jab van kaafi aage barhe) reverse geocoding se area ka naam nikalta hai aur cache karta hai.
6. Jab driver NFC chip tap karta hai, app chip ki ID server ko bhejti hai, server bachay ko pehchan kar parent ko FCM notification deta hai.
7. Geofence logic: van ghar ke 1-2 km qareeb aaye toh "van qareeb hai" notification.

**Database tables (basic):** users, children, vans, trips, locations, nfc_tags, events (board/alight), device_tokens.

## 4. Google Maps API ka kharcha

**Nayi pricing (March 2025 ke baad):** Google ne purana $200 mahana credit khatam kar ke har API/SKU par alag free monthly limit rakh di hai. Aap ke liye mukhya baatein:

| Cheez | Kahan use hoti hai | Andaza kharcha |
|---|---|---|
| Maps SDK for Android / iOS (map dikhana) | Parent aur driver app ka map | Mobile native maps par **free** (unlimited) |
| Geocoding API (reverse geocoding, area ka naam) | Server par | Har mahine ~10,000 requests free, uske baad lagbhag $5 per 1,000 |
| Directions / Routes API (ETA, route) | Server par | Free limit ke baad lagbhag $5-10 per 1,000 |
| Places API | Zaroorat nahi | Use na karein |

**Aap ka andaza (1 van, ~30 parents):**
- Agar server har 60 second mein area ka naam nikale aur trip rozana ~2 ghante ho, toh mahine mein lagbhag 120 x 30 = ~3,600 geocoding requests. Yeh **free limit ke andar** hai.
- ETA har 1-2 minute mein nikalne par bhi shuru mein free limit ke andar rehne ki umeed hai.
- **Mumkin kharcha: $0 se lekar $5-15 mahana** (chhote scale par).

**Kharcha kam rakhne ke tareeqe:**
- Reverse geocoding sirf server par karein, har parent ki app par nahi.
- Result ko cache karein (ek hi gali/area dobara na poochein).
- Sirf tab request karein jab van 300-500 meter se zyada hile.
- Google Cloud Console mein **budget alert aur API quota limit** zaroor lagayein taake ghalti se bill na barhe.
- Maps API key ko sirf apni app (package name + SHA-1) tak restrict karein.
- Agar kharcha bilkul zero chahiye: area ke naam ke liye OpenStreetMap Nominatim (apna server) ya Mapbox/LocationIQ ki free tier use ho sakti hai.

**Zaroori:** Google Maps ke liye billing account (card) lagana padta hai, chahe use free limit mein ho. Pricing badalti rehti hai, isliye Google Maps Platform ki pricing page se current rates confirm kar lein.

## 5. NFC feature ki poori details

**Hardware:** NTAG213 ya NTAG215 stickers / keychains / cards. Har bachay ke liye ek chip, bag mein lagayein. Qeemat lagbhag Rs. 50-300 each.

**Kaise kaam karta hai:**
- Chip mein sirf ek unique ID hoti hai (UID). Server par ek table hoti hai: UID -> bachay ka naam, parent, van.
- Driver ya helper chadhte waqt phone chip ke qareeb (4 cm) la kar tap karta hai.
- App UID padhti hai, server ko bhejti hai (trip ID aur waqt ke saath).
- Server dekhta hai ke is trip mein yeh bachay ka pehla tap hai (chadha) ya doosra (utra), aur parent ko notification bhejta hai.

**Zaroori baatein:**
- Driver ka phone NFC-supported hona chahiye (sab sasti phones mein nahi hota).
- Android par NFC permission aur manifest mein `NFC` permission add karni hoti hai.
- iPhone par NFC sirf tab padhta hai jab app khuli ho aur scan session shuru ho (iPhone 7 ya naya). Har tap se pehle scan shuru karna padta hai.
- Security ke liye sirf UID par bharosa na karein; behtar hai ke chip mein ek random token likha jaye ya server par trip ke andar duplicate tap ko handle kiya jaye.
- Chip khone ya kharab hone par admin se naya chip bachay se link karne ka option rakhein.
- Phone mein NFC kaam na kare toh backup ke taur par app mein manual "Chadha / Utra" button bhi dein.

## 6. Development roadmap (step by step)

### Phase 1: Tayyari (1 hafta)
1. Features final karein aur app ka naam chunein (VanTrack, Safar Saathi, etc.).
2. Google Cloud account banayein, billing on karein, Maps SDK for Android/iOS aur Geocoding API enable karein.
3. Firebase project banayein (FCM ke liye; phone login MVP mein nahi, D-003).
4. GitHub repo banayein: `mobile/` aur `server/`.

### Phase 2: Backend (2-3 hafte)
1. Node.js + TypeScript project, Fastify.
2. PostgreSQL schema aur migrations (Drizzle ORM + drizzle-kit).
3. Auth: koi self-signup nahi. Admin parent/driver ke phone numbers pehle se register karta hai aur unhe bachon/van se link karta hai. Admin har number ke liye ek ek-baar wala code banata hai (WhatsApp par khud bhejta hai). App number + code bhejti hai, server code check kar ke apna JWT (role ke saath) deta hai. Firebase sirf push notifications (FCM) ke liye. Roles: parent, driver, admin. Baad mein Firebase phone OTP bhi jorna hai (D-011).
4. APIs: vans, children, trips (start/end), location update, events (board/alight).
5. Socket.io rooms: har van ka ek room, sirf us van ke parents join kar sakein.
6. FCM se push notifications.
7. Geofence aur reverse geocoding logic (cache ke saath).

### Phase 3: Mobile app (3-4 hafte)
1. `npx create-expo-app` se project, TypeScript on.
2. Navigation (React Navigation), login screens, role-based routing.
3. **Driver:** Start/End Trip, background location (foreground service), NFC scan screen.
4. **Parent:** live map (react-native-maps), area ka naam, ETA, notifications.
5. Push notification setup (expo-notifications / FCM).
6. Offline handling: internet jaye toh locations queue karke baad mein bhejna.

### Phase 4: Testing (1-2 hafte)
- Asli van mein route par test karein (alag alag phones: Samsung, Xiaomi, Oppo battery optimization masle karte hain).
- Battery optimization whitelist ke steps driver ko samjhayein.
- Weak internet par test karein.
- Kam az kam 5-10 parents ke saath pilot chalayein.

### Phase 5: Release (1 hafta, review ke waqt ke saath)
Neeche section 7, 8 aur 9 dekhein.

## 7. Release Method A: APK (bina Play Store)

**Kab sahi hai:** Chhota group, jaldi testing, koi fee nahi.

**Steps:**
1. EAS mein Android build profile `preview` banayein jo APK (`buildType: apk`) nikale:
   - `eas build -p android --profile preview`
2. Build complete hone par download link milta hai.
3. APK ko signed rakhein (EAS khud keystore sambhalta hai). **Keystore ka backup zaroor rakhein.**
4. Distribution:
   - **Firebase App Distribution (free, sab se behtar):** Parents ki emails add karein, unhe link milta hai, update notifications bhi aate hain.
   - Ya APK ko apni website / GitHub Releases par rakh kar link ka **QR code** bana lein.
5. Parents ko batayein: link khol kar APK download karein, "Install unknown apps" (browser ke liye) on karein, install karein.

**Limitations:** Unknown-source permission aur Play Protect warning, manual updates (Firebase mein aasan), iPhone support nahi.

## 8. Release Method B: Google Play Store

**Fee:** Ek baar $25.

**Steps:**
1. Google Play Console developer account banayein (identity verification ke saath).
2. Android ke liye **AAB** (App Bundle) banayein: `eas build -p android --profile production`.
3. Play Console mein app banayein, store listing (naam, description, icon, screenshots) bharein.
4. **Privacy Policy** URL zaroori hai (location data ki wajah se). Free generators ya Notion/GitHub Pages par daal sakte hain.
5. **Data safety form** bharein (location, naam, phone number, kya collect hota hai).
6. **Background location declaration:** Google ko video aur wazahat deni padti hai ke background location kyun chahiye ("school van live tracking"). Yeh review mein sab se zyada waqt leti hai.
7. Foreground service type (`location`) ki declaration bhi deni hoti hai.
8. Content rating questionnaire aur target audience (parents, bachon ke liye nahi) set karein.

**Do tareeqe:**
- **Closed Testing (private):** Sirf aapki di hui email list ya Google Group install kar sakti hai. Opt-in link ka QR bana kar parents ko dein. Koi unknown-source warning nahi, updates automatic.
- **Production (public):** Sab ke liye. Naye personal accounts ko aksar production se pehle ek minimum number of testers ke saath kuch din closed testing karni padti hai (abhi lagbhag 12 testers, 14 din). Yeh shart Play Console mein current dekh lein.

**Meri raaye:** Closed Testing + QR code parents ke liye sab se asaan aur professional hai.

## 9. Release Method C: Apple App Store (iPhone)

**Zaroorat:** Apple Developer Program, **$99 saalana**. Build ke liye Mac zaroori nahi agar EAS Build use karein.

**Steps:**
1. Apple Developer account banayein (individual ya organization).
2. App Store Connect mein app record banayein (Bundle ID).
3. `eas build -p ios --profile production`, phir `eas submit -p ios`.
4. **Private distribution:**
   - **TestFlight:** Free, 10,000 tak testers, email ya public link se invite. Build 90 din tak chalti hai, phir naya upload karna padta hai. Chhote group ke liye sab se asaan.
   - **Ad Hoc:** Sirf 100 registered devices, UDID chahiye (asaan nahi).
5. **Public release:** App Review se guzarna padta hai.

**iOS ki khaas baatein:**
- Background location ke liye "Always" permission aur Info.plist mein wazahat likhni hoti hai (UIBackgroundModes: location).
- Apple review mein privacy policy, account deletion option (agar signup hai), aur demo login account maangta hai. **Reviewer ke liye test driver/parent account zaroor dein.**
- NFC ke liye Core NFC capability aur usage description (`NFCReaderUsageDescription`) chahiye.
- Agar driver Android use karta hai toh iPhone ki zaroorat sirf parents ke liye hogi, aur NFC wala hissa driver app mein hi rahega.

## 10. Kul kharcha ka andaza

| Item | Kharcha |
|---|---|
| Google Play Developer account | $25 (ek baar) |
| Apple Developer account (agar iPhone parents hain) | $99 (saalana) |
| Server (VPS) | $5-10 mahana |
| Google Maps APIs | $0-15 mahana (chhote scale par) |
| Firebase (FCM, App Distribution) | Free tier kaafi. Phone OTP MVP mein istemal nahi hota; baad mein lagne par uska SMS/verification kharcha schools ke paisay se (D-011) |
| EAS Build | Free tier mein limited builds, zyada ke liye ~$19 mahana |
| NFC chips | Rs. 50-300 per bachay |
| Driver ka phone (agar na ho) | Rs. 15,000-20,000 (NFC wala), plus data SIM |
| GPS tracker (optional alternative) | Rs. 4,000-15,000 + SIM |

Qeematein andaza hain aur badalti rehti hain.

## 11. Security aur privacy (bohot zaroori, bachon ka data hai)

- Sirf us bachay ke parents hi us van ki location dekh sakein (server par authorization check, sirf app par nahi).
- Sirf **trip chalte waqt** location dikhayein, trip ke baad nahi.
- HTTPS / WSS har jagah, passwords hashed (bcrypt/argon2).
- Location history 30 din baad automatically delete hogi (D-021). Ye har school ke liye alag set ho sakta hai (`schools.retention_days`, 1-365 din); kisi school ko kam ya zyada chahiye to sirf us school ka number badalte hain. Schools ko ye bata sakte hain: "trip ke dauran location dikhti hai, trip ke baad 30 din tak record rehta hai, phir khud delete ho jata hai."
- Privacy policy mein saaf likhein ke kya data lete hain aur kyun.
- Driver ki apni privacy: location sirf trip ke dauran track ho.
- Server ke secrets (.env) kabhi app mein na rakhein; Maps API key restrict karein.
- Rate limiting aur input validation lagayein.
- APK/code ki hifazat (D-019): asli logic server par, app mein koi secret nahi, sirf release build, APK sirf invite se (Firebase App Distribution), admin ke code ke bina app kaam na kare, Maps key package + SHA-1 se restrict, school ke saath contract/NDA, GitHub repo private. Code copy hona bilkul rokna mumkin nahi, sirf mushkil aur be-faida banate hain.
- Login code 7 din valid, sirf ek baar chalta hai (D-022). Expire ho jaye to parent school admin se kahta hai aur admin naya code banata hai (purana khud revoke ho jata hai). School validity badhana ya ghatana chahe (1 se 30 din) to Donia badal deti hain.
- Trial khatam hone par (D-018, D-019): sirf school admin ko message, parents ko nahi; grace period (7 din, per school) ke baad server tracking band kar deta hai.

## 12. Common masle aur hal

- **Background location band ho jana (Xiaomi, Oppo, Vivo, Samsung):** Driver ko battery optimization "Unrestricted" karna sikhayein; foreground notification ko band na karein.
- **GPS drift / jhatke:** Kam accuracy wali readings filter karein, marker ko smooth animate karein.
- **Internet kamzor:** Locations ko local queue mein rakh kar baad mein bhejein.
- **Driver trip end karna bhool jaye:** Server par auto-timeout aur reminder notification.
- **Notification na aana:** FCM token update logic, Android 13+ notification permission.
- **Bachay ka chip kharab / gum:** Manual board/alight option aur admin se chip replace.

## 13. Sab se behtar rasta (meri sifarish)

1. **Pehle MVP banayein:** Ek van, driver app + parent app, live map, trip start/end, push notification. Android only.
2. **Distribution:** Play Store **Closed Testing** + QR code (ya shuru mein Firebase App Distribution).
3. **Phir NFC add karein** jab basic tracking stable ho jaye.
4. **iPhone parents hon toh** TestFlight use karein ($99 saalana).
5. **Kharcha control:** Google Cloud mein budget alert pehle din se lagayein.
6. Phir doosri vans ya schools ke liye scale karein.

**Andaza waqt:** Akele developer ke liye MVP lagbhag 6-10 hafte, NFC aur iOS release ke saath 10-14 hafte.

## 14. Agla qadam

Main in mein se kisi bhi hissay ka **asli code** likh kar de sakta hoon: backend ka starter (Node.js + Socket.io), driver ki background location screen, parent ka live map, ya NFC scan screen. Bata dein kahan se shuru karna hai.

## 15. Update log

| Date | Change |
|---|---|
| 2026-10-19 | §2 (Backend, Database, Auth rows) and §6 Phase 2 steps 1–3 updated to match DECISIONS.md: D-001 Fastify, D-002 Drizzle, D-003 Firebase phone OTP with no self-signup. |
| 2026-10-20 | §2 Auth row, §6 Phase 1 step 3, §6 Phase 2 step 3 and §10 Firebase row updated: MVP login is phone number + admin-issued one-time code (no SMS); Firebase only for FCM; Firebase phone OTP planned as a later update (DECISIONS.md D-003 amendment, D-011). |
| 2026-10-20 | §2 Hosting row updated (D-013). Multi-school design (D-012): one database, `school_id` on every school-owned table, Row Level Security, per-school feature flags; roles parent/driver/school_admin/super_admin. Package name com.doniabatool.vantrack (D-014). |
| 2026-10-21 | §11 updated with APK/code protection rules and trial/grace-period behaviour (D-018, D-019). |
| 2026-10-22 | Database now has 11 tables (added schools, school_features, login_codes) with school isolation and Row Level Security (D-020). Guide section 3 table list is superseded by `server/src/db/schema.ts`. |
| 2026-10-22 | §11: location history retention fixed at 30 days, adjustable per school (D-021). |
| 2026-10-22 | Pilot data is loaded with `pnpm seed` from a CSV (D-015, D-022); login codes are 8 characters, hashed with HMAC-SHA256 + server pepper, valid 7 days. |
| 2026-10-22 | §11: login code validity (7 days) and the reissue process added for school demos (D-022). |
| 2026-10-26 | Login API built (D-023): phone + one-time code -> 15-minute access JWT + long-lived refresh token (hashed in `auth_sessions`), wrong-code lockout, rate limits, trial/grace check at login and on every request. Database now has 12 tables. |
| 2026-10-27 | Trip, location and parent-view APIs built (D-024). Parents see a van's position only during an active trip and only for their own child; location uploads are batches of up to 50 points. |
| 2026-10-27 | P2 live tracking built (D-025): Redis keeps only the latest van position, Socket.io rooms per van are joined by the server after checking the child belongs to the parent, access is re-checked every minute, old locations are deleted hourly per school retention (30 days default). |
