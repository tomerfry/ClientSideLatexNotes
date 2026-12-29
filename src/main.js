/* Lemma entry point. */

import { mountShell } from './ui/shell.js';
import { describeBuild, loadBuildInfo } from './version.js';

const shell = mountShell(document.getElementById('app'));

loadBuildInfo().then((info) => shell.setVersion(describeBuild(info)));
