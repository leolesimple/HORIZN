import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';
import { expect, it } from 'vitest';

const Database = createRequire(import.meta.url)('better-sqlite3');

const FILES: Record<string, string> = {
  'stops.txt': 'stop_id,stop_name\nIDFM:a,A\n',
  'routes.txt': 'route_id,route_short_name,route_type,route_color\nr,L,2,D282BE\n',
  'trips.txt': 'route_id,service_id,trip_id,trip_headsign\nr,s,t,POPU\n',
  'stop_times.txt': 'trip_id,arrival_time,departure_time,stop_id,stop_sequence\nt,10:00:00,10:00:00,IDFM:a,1\n',
  'calendar.txt': 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\ns,1,1,1,1,1,1,1,20260101,20991231\n',
  'calendar_dates.txt': 'service_id,date,exception_type\ns,20261225,2\n',
  'shapes.txt': 'shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\n',
};

/** Archive ZIP sans compression. */
function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const fields = Buffer.alloc(26);
    fields.writeUInt16LE(20, 0);
    fields.writeUInt32LE(crc32(data), 10);
    fields.writeUInt32LE(data.length, 14);
    fields.writeUInt32LE(data.length, 18);
    fields.writeUInt16LE(name.length, 22);
    const local = Buffer.concat([Buffer.from('504b0304', 'hex'), fields, Buffer.from(name), data]);
    const entry = Buffer.alloc(14);
    entry.writeUInt32LE(offset, 10);
    central.push(Buffer.concat([Buffer.from('504b01021400', 'hex'), fields, entry, Buffer.from(name)]));
    locals.push(local);
    offset += local.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

it('importe les exceptions et reconstruit une base plus ancienne sans nouveau ZIP', () => {
  const dir = mkdtempSync(join(tmpdir(), 'horizn-setup-'));
  const db = join(dir, 'gtfs.db');
  writeFileSync(join(dir, 'gtfs.zip'), zip(FILES));
  const run = () => execFileSync(process.execPath, [fileURLToPath(new URL('../js/scripts/setupGTFS.js', import.meta.url))], {
    env: { ...process.env, DATABASE_PATH: db, GTFS_ZIP_PATH: join(dir, 'gtfs.zip'), QUIET_MODE: '' },
    encoding: 'utf-8',
  });
  const query = <T,>(fn: (handle: any) => T): T => {
    const handle = new Database(db);
    try { return fn(handle); } finally { handle.close(); }
  };

  run();
  expect(query(h => h.prepare('SELECT * FROM calendar_dates').all())).toEqual([{ service_id: 's', date: '20261225', exception_type: 2 }]);
  expect(run()).toContain('ZIP inchangé');

  // Base de production d'avant la table : même ZIP, donc même hash
  query(h => { h.exec('DROP TABLE calendar_dates'); h.pragma('user_version = 0'); });
  expect(run()).not.toContain('ZIP inchangé');
  expect(query(h => h.prepare('SELECT COUNT(*) AS n FROM calendar_dates').get())).toEqual({ n: 1 });
});
