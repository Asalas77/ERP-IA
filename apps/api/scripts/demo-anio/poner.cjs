/* global Buffer */
const fs=require('fs');const b=Buffer.alloc(4096);b.writeBigInt64LE(BigInt(process.argv[2]));const f=fs.openSync('/reloj/desfase',fs.existsSync('/reloj/desfase')?'r+':'w+');fs.writeSync(f,b,0,4096,0);fs.closeSync(f);
