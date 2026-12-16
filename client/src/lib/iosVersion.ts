/**
 * Apple iOS build number & marketing version decoder (`client/src/lib/iosVersion.ts`).
 *
 * Maps raw Apple Profile Service `VERSION` build strings (e.g. `24B156` -> `iOS 27.2.1`)
 * and detects whether the user's iPhone supports iOS 27+ PC-free on-device pairing.
 */

export interface IosBuildInfo {
  displayLabel: string;
  majorVersion: number | null;
  supportsPcFreePairing: boolean;
}

const KNOWN_BUILD_MAP: Record<string, { label: string; major: number }> = {
  '24B156': { label: 'iOS 27.2.1', major: 27 },
  '24B150': { label: 'iOS 27.2', major: 27 },
  '24A348': { label: 'iOS 27.0', major: 27 },
};

export function parseIosBuildInfo(rawVersion: string | null | undefined): IosBuildInfo {
  if (!rawVersion) {
    return { displayLabel: 'iOS', majorVersion: null, supportsPcFreePairing: false };
  }

  const stripped = rawVersion.trim().replace(/^iOS\s*/i, '');
  if (!stripped) {
    return { displayLabel: 'iOS', majorVersion: null, supportsPcFreePairing: false };
  }

  const upper = stripped.toUpperCase();
  if (KNOWN_BUILD_MAP[upper]) {
    const known = KNOWN_BUILD_MAP[upper];
    return {
      displayLabel: known.label,
      majorVersion: known.major,
      supportsPcFreePairing: known.major >= 27,
    };
  }

  // Marketing version format like `27.2.1` or `18.2`
  const semverMatch = stripped.match(/^(\d{2})(?:\.\d+){0,2}$/);
  if (semverMatch) {
    const major = Number(semverMatch[1]);
    return {
      displayLabel: `iOS ${stripped}`,
      majorVersion: major,
      supportsPcFreePairing: major >= 27,
    };
  }

  // Apple Darwin build code format like `24B156`, `23E246`, `22C150`, `21F79`
  const buildMatch = upper.match(/^(\d{2})([A-Z])\d+[A-Z]?$/);
  if (buildMatch) {
    const buildMajor = Number(buildMatch[1]);
    let iosMajor: number | null = null;
    if (buildMajor >= 24) {
      // 24x = iOS 27 (2026), 25x = iOS 28 (2027), etc.
      iosMajor = buildMajor + 3;
    } else if (buildMajor === 23) {
      // 23x = iOS 26 (2025)
      iosMajor = 26;
    } else if (buildMajor >= 18 && buildMajor <= 22) {
      // 22x = iOS 18, 21x = iOS 17, 20x = iOS 16, etc.
      iosMajor = buildMajor - 4;
    }

    if (iosMajor !== null) {
      return {
        displayLabel: `iOS ${iosMajor} (${upper})`,
        majorVersion: iosMajor,
        supportsPcFreePairing: iosMajor >= 27,
      };
    }
  }

  return {
    displayLabel: `iOS ${stripped}`,
    majorVersion: null,
    supportsPcFreePairing: false,
  };
}
