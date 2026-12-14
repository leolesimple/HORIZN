'use strict';

/**
 * GTFSRefreshService — planificateur interne du réimport GTFS.
 *
 * Lance js/scripts/setupGTFS.js dans un processus séparé (les insertions
 * better-sqlite3 sont synchrones et bloqueraient l'API), au démarrage puis
 * toutes les 6 h. Le script décide seul s'il faut télécharger et importer.
 * Actif uniquement si GTFS_AUTO_REFRESH vaut 1 (défini dans le Dockerfile).
 */

const path = require('path');
const { spawn } = require('child_process');
const gtfs   = require('./GTFSService');
const status = require('./SystemStatusService');

const SCRIPT      = path.join(__dirname, '..', 'scripts', 'setupGTFS.js');
const INTERVAL_MS = 6 * 3600 * 1000;

let _timer = null;
let _child = null;

/** Met à jour la source `static` sans attendre qu'un client interroge l'API. */
function _reportStatic() {
  try {
    if (gtfs.hasService()) status.reportSourceOk('static');
    else status.reportSourceDown('static', new Error('Calendrier GTFS vide ou périmé'));
  } catch (err) {
    status.reportSourceDown('static', err);
  }
}

/** Lance un import, sauf si le précédent tourne encore. */
function run() {
  if (_child) return Promise.resolve(false);

  return new Promise((resolve) => {
    _child = spawn(process.execPath, [SCRIPT], { stdio: 'inherit' });
    const done = (ok) => {
      _child = null;
      _reportStatic();
      resolve(ok);
    };
    _child.on('error', (err) => {
      console.error(`[ERROR] Refresh GTFS impossible à lancer : ${err.message}`);
      done(false);
    });
    _child.on('exit', (code, signal) => {
      if (code !== 0) console.error(`[ERROR] Refresh GTFS échoué (${signal || `code ${code}`})`);
      done(code === 0);
    });
  });
}

function start() {
  const enabled = ['1', 'true', 'yes', 'on'].includes(String(process.env.GTFS_AUTO_REFRESH || '').toLowerCase());
  if (!enabled || _timer) return;
  run();
  _timer = setInterval(run, INTERVAL_MS);
  _timer.unref();
}

function stop() {
  clearInterval(_timer);
  _timer = null;
  if (_child) _child.kill('SIGTERM');
}

module.exports = { run, start, stop };
