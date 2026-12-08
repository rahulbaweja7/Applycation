// localStorage keys used by the Gmail import page, namespaced per user.

/** Keys holding email-derived content; these must not outlive the session. */
const SCAN_RESULT_KEY = /^gmail_import_.+_(apps_v1|last_scan_at)$/;

/**
 * @param {string} userId
 * @param {'apps_v1'|'last_scan_at'|'pending_scan_id'} suffix
 * @returns {string}
 */
export const gmailImportKey = (userId, suffix) => `gmail_import_${userId}_${suffix}`;

/**
 * Whether this browser is still signed in as the given user. Reads the stored
 * session, which every tab shares and logout removes.
 * @param {string} userId
 * @returns {boolean}
 */
export const isSignedInAs = (userId) => {
  try {
    return JSON.parse(localStorage.getItem('user'))?._id === userId;
  } catch (_) {
    return false;
  }
};

/**
 * Removes saved scan results. The pending scan id stays: it holds no email
 * content, the server checks its owner, and it is how an unfinished scan is recovered.
 */
export const clearSavedScanResults = () => {
  Object.keys(localStorage)
    .filter((key) => SCAN_RESULT_KEY.test(key))
    .forEach((key) => localStorage.removeItem(key));
};
