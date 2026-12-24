import { fileURLToPath } from 'node:url';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import dotenv from 'dotenv';

// stdout est réservé au protocole : les journaux des services partent sur stderr
console.log = console.error;
console.info = console.error;

// Le client MCP choisit le dossier de lancement ; les chemins du .env sont relatifs au dépôt
process.chdir(fileURLToPath(new URL('../..', import.meta.url)));
dotenv.config();

// Import différé : les services lisent l'environnement à leur chargement
const { deps } = await import('./deps.ts');
const { createMcpServer } = await import('./server.ts');
const { createDocumentSaver } = await import('./documents.ts');
const { loadInfostationSkills } = await import('./skills.ts');

// En local seulement, les documents sont écrits sur le disque
const saveDocument = createDocumentSaver(process.env.INFOSTATION_OUTPUT_DIR);
const extensions = [await loadInfostationSkills()];
serveStdio(() => createMcpServer({ ...deps, saveDocument, extensions }));
