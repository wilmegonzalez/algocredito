// Test entrypoint: the same custodian/public app, without unrelated workers.
import {createApp} from '../../src/app.js';
import {startPublicEvidenceCustodian} from '../../src/institution-evidence/custodian.js';
const custodian=await startPublicEvidenceCustodian();
const server=createApp().listen(4311,'127.0.0.1');
process.send?.('ready');
process.on('SIGTERM',()=>{custodian?.close();server.close();setTimeout(()=>process.exit(0),100).unref();});
