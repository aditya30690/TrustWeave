// Same rules as the server (backend/app/schemas/auth.py ResetPasswordRequest), checked here for a quicker answer.
export function passwordProblem(password, confirmation) {
  if (password.length < 10) return 'Use at least 10 characters.';
  if (password.length > 128) return 'Use at most 128 characters.';
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return 'Use both letters and numbers.';
  if (password !== confirmation) return 'The two passphrases do not match.';
  return null;
}
