/**
 * Rules for attaching a Google identity to an existing email/password account.
 *
 * Registration does not require proving ownership of the email address, so an
 * unverified account may have been created by someone other than the inbox
 * owner. Google sign-in is that proof: when it arrives for an unverified
 * account, credentials set by whoever registered it are removed and their
 * sessions revoked, so only the verified owner keeps access.
 */

/**
 * Whether Google vouches for the email on this profile.
 * Only a verified Google email may be used to match an existing account.
 * @param {{ emails?: Array<{ value: string, verified?: boolean|string }> }} profile
 * @returns {boolean}
 */
const isGoogleEmailVerified = (profile) => {
  const verified = profile?.emails?.[0]?.verified;
  return verified === true || verified === 'true';
};

/**
 * Links a Google identity to an account matched by email and saves it.
 * @param {import('mongoose').Document & { isEmailVerified: boolean, tokenVersion?: number }} user
 * @param {{ id: string, displayName?: string, photos?: Array<{ value: string }> }} profile
 * @returns {Promise<import('mongoose').Document>} the saved user
 */
const linkGoogleToExistingUser = async (user, profile) => {
  if (!user.isEmailVerified) {
    user.password = undefined;
    user.emailVerificationToken = undefined;
    user.emailVerificationExpires = undefined;
    user.passwordResetToken = undefined;
    user.passwordResetExpires = undefined;
    user.tokenVersion = (user.tokenVersion ?? 0) + 1;
  }

  user.googleId = profile.id;
  const pictureUrl = profile.photos?.[0]?.value;
  if (!user.picture && pictureUrl) user.picture = pictureUrl;
  if (!user.name && profile.displayName) user.name = profile.displayName;
  user.isEmailVerified = true;

  await user.save();
  return user;
};

module.exports = { isGoogleEmailVerified, linkGoogleToExistingUser };
