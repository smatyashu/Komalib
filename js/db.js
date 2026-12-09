// Firebase Auth + Firestore layer.
// The Firebase SDK is loaded dynamically with a fallback CDN, so if it is blocked
// (ad blocker, network, CDN outage) the rest of the site still works in browse-only mode.
import { firebaseConfig } from './firebase-config.js';

const V = '10.14.1';
const CDNS = [
  ['app', 'auth', 'firestore'].map((m) => `https://www.gstatic.com/firebasejs/${V}/firebase-${m}.js`),
  ['app', 'auth', 'firestore'].map((m) => `https://esm.sh/firebase@${V}/${m}`),
  ['app', 'auth', 'firestore'].map((m) => `https://cdn.jsdelivr.net/npm/firebase@${V}/+esm`.replace('/+esm', `/${m}/+esm`)),
];

const keyOk = !String(firebaseConfig.apiKey || '').startsWith('YOUR_');

async function loadSdk() {
  for (const urls of CDNS) {
    try { return await Promise.all(urls.map((u) => import(u))); }
    catch (e) { console.warn('Firebase SDK failed to load from', urls[0], e); }
  }
  return null;
}

const sdk = keyOk ? await loadSdk() : null;

/** True when Firebase keys are filled in AND the SDK loaded. */
export const configured = !!sdk;
/** True when keys are present but the SDK could not be downloaded. */
export const sdkFailed = keyOk && !sdk;

let auth, db, A, F;
if (sdk) {
  const [app, authMod, fsMod] = sdk;
  A = authMod; F = fsMod;
  const fbApp = app.initializeApp(firebaseConfig);
  auth = A.getAuth(fbApp);
  // Long polling works through ad blockers, proxies and VPNs that break Firestore's default streaming connection.
  // Optional: set databaseId in firebase-config.js if your Firestore database isn't named "(default)".
  db = F.initializeFirestore(fbApp, { experimentalForceLongPolling: true, useFetchStreams: false }, firebaseConfig.databaseId || '(default)');
}

export const USERNAME_RE = /^[a-z0-9_]{3,20}$/;

export function onUser(cb) {
  if (!configured) return cb(null);
  A.onAuthStateChanged(auth, cb);
}

export const signUpEmail = (email, pw) => A.createUserWithEmailAndPassword(auth, email, pw);
export const signInEmail = (email, pw) => A.signInWithEmailAndPassword(auth, email, pw);
export const signInGoogle = () => A.signInWithPopup(auth, new A.GoogleAuthProvider());
export const logOut = () => A.signOut(auth);

export async function isUsernameFree(name) {
  const snap = await F.getDoc(F.doc(db, 'usernames', name.toLowerCase()));
  return !snap.exists();
}

/** Create or update a profile. Claims the username atomically so it stays unique. */
export async function saveProfile(uid, data, oldUsername) {
  const name = String(data.username || '').toLowerCase();
  if (!USERNAME_RE.test(name)) throw new Error('Username must be 3-20 characters: letters, numbers, underscore.');
  const nameRef = F.doc(db, 'usernames', name);
  const userRef = F.doc(db, 'users', uid);
  await F.runTransaction(db, async (tx) => {
    const nameSnap = await tx.get(nameRef);
    const userSnap = await tx.get(userRef);
    if (nameSnap.exists() && nameSnap.data().uid !== uid) throw new Error('That username is already taken.');
    if (!nameSnap.exists()) tx.set(nameRef, { uid });
    if (oldUsername && oldUsername !== name) tx.delete(F.doc(db, 'usernames', oldUsername));
    const payload = { ...data, username: name, usernameLower: name, updatedAt: F.serverTimestamp() };
    if (!userSnap.exists()) payload.createdAt = F.serverTimestamp();
    tx.set(userRef, payload, { merge: true });
  });
}

export async function getProfile(uid) {
  const snap = await F.getDoc(F.doc(db, 'users', uid));
  return snap.exists() ? { uid, ...snap.data() } : null;
}

export async function getProfileByUsername(name) {
  const n = await F.getDoc(F.doc(db, 'usernames', name.toLowerCase()));
  if (!n.exists()) return null;
  return getProfile(n.data().uid);
}

export async function getList(uid) {
  const snap = await F.getDocs(F.collection(db, 'users', uid, 'list'));
  return snap.docs.map((d) => d.data());
}

export const saveEntry = (uid, entry) =>
  F.setDoc(F.doc(db, 'users', uid, 'list', String(entry.mediaId)), { ...entry, updatedAt: Date.now() });

export const removeEntry = (uid, mediaId) => F.deleteDoc(F.doc(db, 'users', uid, 'list', String(mediaId)));

export async function logReadingActivity(uid, dateKey, delta) {
  if (!configured || !uid || !dateKey || !(delta > 0)) return;
  await F.setDoc(
    F.doc(db, 'users', uid),
    { activity: { [dateKey]: F.increment(delta) } },
    { merge: true }
  );
}

export async function recentUsers(n = 8) {
  if (!configured) return [];
  const snap = await F.getDocs(F.query(F.collection(db, 'users'), F.orderBy('createdAt', 'desc'), F.limit(n)));
  return snap.docs.map((d) => ({ uid: d.id, ...d.data() }));
}
