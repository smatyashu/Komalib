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
    const payload = { ...data, username: name, usernameLower: name, displayNameLower: String(data.displayName || '').trim().toLowerCase().slice(0, 40), updatedAt: F.serverTimestamp() };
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

// Firestore rejects `undefined`, so drop those keys.
const defined = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
export const saveEntry = (uid, entry) =>
  F.setDoc(F.doc(db, 'users', uid, 'list', String(entry.mediaId)), { ...defined(entry), updatedAt: Date.now() });

export const removeEntry = (uid, mediaId) => F.deleteDoc(F.doc(db, 'users', uid, 'list', String(mediaId)));

export async function logReadingActivity(uid, dateKey, delta) {
  if (!configured || !uid || !dateKey || !delta) return;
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

/** Merge a few fields into the profile document (e.g. the weekly goal). */
export const updateProfileFields = (uid, fields) => F.setDoc(F.doc(db, 'users', uid), fields, { merge: true });

/** People search: prefix match on username and on display name (both stored lower-case). A leading @ means username only. */
export async function searchUsers(term, n = 24) {
  if (!configured) return [];
  let t = String(term || '').trim().toLowerCase();
  const usernameOnly = t.startsWith('@');
  t = t.replace(/^@/, '').slice(0, 40);
  if (t.length < 2) return [];
  const by = (field) => F.getDocs(F.query(F.collection(db, 'users'), F.where(field, '>=', t), F.where(field, '<=', t + '\uf8ff'), F.limit(n)));
  const snaps = await Promise.all([by('usernameLower'), ...(usernameOnly ? [] : [by('displayNameLower').catch(() => ({ docs: [] }))])]);
  const seen = new Map();
  for (const snap of snaps) for (const d of snap.docs) if (!seen.has(d.id)) seen.set(d.id, { uid: d.id, ...d.data() });
  // Exact username first, then usernames that start with the term, then the rest alphabetically.
  const rank = (u) => (u.usernameLower === t ? 0 : String(u.usernameLower).startsWith(t) ? 1 : 2);
  return [...seen.values()].filter((u) => u.username).sort((a, b) => rank(a) - rank(b) || String(a.displayName).localeCompare(String(b.displayName))).slice(0, n);
}

/**
 * Permanently deletes the signed-in member's data and login.
 * The profile document goes first: if the database rules refuse that, nothing else has been touched.
 */
export async function deleteAccount(uid, username) {
  const u = auth.currentUser;
  if (!u || u.uid !== uid) throw new Error('You are not signed in.');
  const last = Date.parse(u.metadata?.lastSignInTime || '');
  if (!last || Date.now() - last > 5 * 60e3) throw new Error('For your safety, log out, log back in, and then delete your account right away.');
  await F.deleteDoc(F.doc(db, 'users', uid));
  const snap = await F.getDocs(F.collection(db, 'users', uid, 'list'));
  for (let i = 0; i < snap.docs.length; i += 400) {
    const b = F.writeBatch(db);
    snap.docs.slice(i, i + 400).forEach((d) => b.delete(d.ref));
    await b.commit();
  }
  if (username) await F.deleteDoc(F.doc(db, 'usernames', username)).catch(() => {});
  await A.deleteUser(u);
}

/** Number of members, for the home page. Returns 0 when it cannot be counted. */
export async function countUsers() {
  if (!configured) return 0;
  try { return (await F.getCountFromServer(F.collection(db, 'users'))).data().count; } catch { return 0; }
}
