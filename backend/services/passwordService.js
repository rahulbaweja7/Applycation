/**
 * Sets a new password and invalidates every token issued before it, so a
 * password change actually locks out whoever else was signed in.
 * @param {import('mongoose').Document & { password?: string, tokenVersion?: number }} user
 * @param {string} newPassword plain text; hashed by the User pre-save hook
 * @returns {Promise<import('mongoose').Document>} the saved user
 */
const setPasswordAndRevokeSessions = async (user, newPassword) => {
  user.password = newPassword;
  user.tokenVersion = (user.tokenVersion ?? 0) + 1;
  await user.save();
  return user;
};

module.exports = { setPasswordAndRevokeSessions };
