/* Build information. version.json in the repository says "dev"; the Pages
 * build (tools/build-site.mjs) rewrites it with the deployed commit. */

const FALLBACK = { version: '0.0.0', commit: 'dev', builtAt: null };

export async function loadBuildInfo() {
  try {
    const res = await fetch(new URL('../version.json', import.meta.url), { cache: 'no-store' });
    if (!res.ok) throw new Error(String(res.status));
    return { ...FALLBACK, ...(await res.json()) };
  } catch {
    return FALLBACK;
  }
}

/** "v0.1.0 · 1a2b3c4" (or "· dev" for a local checkout). */
export function describeBuild(info) {
  const commit = info.commit && info.commit !== 'dev' ? info.commit.slice(0, 7) : 'dev';
  return `v${info.version} · ${commit}`;
}
