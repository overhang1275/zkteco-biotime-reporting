const MINIMUM_WAL_RESET_VERSION = [3, 51, 3];

export function supportsWALResetFix(version: string): boolean {
  if (!/^\d+\.\d+\.\d+$/.test(version)) return false;
  const actual = version.split(".").map(Number);

  for (let index = 0; index < MINIMUM_WAL_RESET_VERSION.length; index += 1) {
    if (actual[index] !== MINIMUM_WAL_RESET_VERSION[index]) {
      return actual[index] > MINIMUM_WAL_RESET_VERSION[index];
    }
  }

  return true;
}
