/** Counts for browser journeys come from the files the server ships, not a fixed roster. */
import { INSTALLED_SCRIPT_KEYS, ONBOARDING_GUIDE_KEY } from '@docket/shared';
import { DEFAULT_BUNDLED_ROOT, readBundledFiles } from '../../../server/src/jobs/bundled.js';

const { files, problems } = readBundledFiles(DEFAULT_BUNDLED_ROOT);
if (problems.length > 0) throw new Error(`Bundled agent files: ${problems.join('; ')}`);

const defaults = files.filter((file) => !file.key.startsWith('template:'));
const installed = defaults.filter((file) => file.key !== ONBOARDING_GUIDE_KEY);

/** Default table includes the onboarding guide and one heading row. */
export const defaultAgentFileRows = defaults.length + 1;
/** A repo install includes every installed agent file, the scripts and its connection. */
export const repoInstallFileCount = installed.length + INSTALLED_SCRIPT_KEYS.length + 1;
/** The run's instruction summary shows one file by name, then this many more. */
export const otherInstructionFiles = installed.length - 1;
/** Each docket-worker reference should exist in the installed repo. */
export const workerReferenceNames = installed
  .filter((file) => file.key.startsWith('skill:docket-worker--'))
  .map((file) => `${file.key.slice('skill:docket-worker--'.length)}.md`)
  .sort();
