export interface BuildInfo {
  version: string;
  releaseTag: string;
  releaseUrl: string;
  hasReleaseTag: boolean;
  commitSha: string;
  commitShort: string;
  commitUrl: string;
  repoUrl: string;
  authorName: string;
  authorUrl: string;
  buildDate: string;
  hasCommit: boolean;
}

const version = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.0.0';
const rawReleaseTag = typeof __APP_RELEASE_TAG__ !== 'undefined' ? __APP_RELEASE_TAG__ : '';
const commitSha = typeof __APP_COMMIT_SHA__ !== 'undefined' ? __APP_COMMIT_SHA__ : '';
const commitShort = typeof __APP_COMMIT_SHORT__ !== 'undefined' ? __APP_COMMIT_SHORT__ : '';
const buildDate = typeof __APP_BUILD_DATE__ !== 'undefined' ? __APP_BUILD_DATE__ : '';
const repoUrl =
  typeof __APP_REPO_URL__ !== 'undefined'
    ? __APP_REPO_URL__
    : 'https://github.com/JPacoch/wkwadrans';

const hasReleaseTag = /^v\d+(?:\.\d+)*(?:-[\w.-]+)?$/i.test(rawReleaseTag);
const releaseTag = hasReleaseTag ? rawReleaseTag : `v${version}`;
const hasCommit = /^[0-9a-f]{7,40}$/i.test(commitSha);

export const BUILD_INFO: BuildInfo = {
  version,
  releaseTag,
  releaseUrl: hasReleaseTag ? `${repoUrl}/releases/tag/${releaseTag}` : `${repoUrl}/releases`,
  hasReleaseTag,
  commitSha,
  commitShort: hasCommit ? commitShort || commitSha.slice(0, 7) : 'dev',
  commitUrl: hasCommit ? `${repoUrl}/commit/${commitSha}` : repoUrl,
  repoUrl,
  authorName: 'Jakub Pacocha',
  authorUrl: 'https://www.jakubpacocha.com/',
  buildDate,
  hasCommit,
};
