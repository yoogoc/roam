// Local model of AWS HeadObject/GetObject Range + If-Match, following:
// https://docs.aws.amazon.com/AmazonS3/latest/API/API_GetObject.html
// No live credentials or objects. Owner mock discovery was skipped because
// this CLI session is signed out. Unsupported operations return 501.
const http = require('http');
const etag = '"roam-zip-fixture"';
const entries = 2001;
const records = [];
for (let i = 0; i < entries; i++) {
  const name = Buffer.from(`docs/file-${String(i).padStart(4, '0')}.txt`);
  const header = Buffer.alloc(46);
  header.writeUInt32LE(0x02014b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(20, 6);
  header.writeUInt16LE(name.length, 28);
  records.push(header, name);
}
const directory = Buffer.concat(records);
function archive(zip64, extraSize = 0) {
  const offset = zip64 ? 5 * 1024 ** 3 : 64 * 1024 ** 2;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  let trailer;
  if (zip64) {
    const end = Buffer.alloc(56 + extraSize);
    end.writeUInt32LE(0x06064b50, 0);
    end.writeBigUInt64LE(BigInt(44 + extraSize), 4);
    end.writeUInt16LE(45, 12);
    end.writeUInt16LE(45, 14);
    end.writeBigUInt64LE(BigInt(entries), 24);
    end.writeBigUInt64LE(BigInt(entries), 32);
    end.writeBigUInt64LE(BigInt(directory.length), 40);
    end.writeBigUInt64LE(BigInt(offset), 48);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    locator.writeBigUInt64LE(BigInt(offset + directory.length), 8);
    locator.writeUInt32LE(1, 16);
    eocd.writeUInt16LE(0xffff, 8);
    eocd.writeUInt16LE(0xffff, 10);
    eocd.writeUInt32LE(0xffffffff, 12);
    eocd.writeUInt32LE(0xffffffff, 16);
    trailer = Buffer.concat([end, locator, eocd]);
  } else {
    eocd.writeUInt16LE(entries, 8);
    eocd.writeUInt16LE(entries, 10);
    eocd.writeUInt32LE(directory.length, 12);
    eocd.writeUInt32LE(offset, 16);
    trailer = eocd;
  }
  return {offset, metadata: Buffer.concat([directory, trailer])};
}
const classic = archive(false);
const zip64 = archive(true);
const extendedZip64 = archive(true, 70000);
// Python zipfile-generated Stored/Deflate fixture, relocated to a virtual
// 64 MiB object. Payload bytes stay near zero; the directory and maximum ZIP
// comment stay at the end, so clients must use separate bounded ranges.
const extractZip = Buffer.from('UEsDBBQAAAAAAMCwVV0dc+5tDgAAAA4AAAARAAAAZm9sZGVyL3N0b3JlZC50eHRzdG9yZWQgY29udGVudFBLAwQUAAAACADAsFVddnaFayIAAACkBgAAGgAAAGZvbGRlci9uZXN0ZWQvZGVmbGF0ZWQudHh0S0lNy0ksSU1RSM7PK0nNK+FKGRUYFRgVGBUYFRgVGBwCAFBLAwQUAAAAAADAsFVdAAAAAAAAAAAAAAAADQAAAGZvbGRlci9lbXB0eS9QSwMEFAAAAAAAwLBVXSQTAvcSAAAAEgAAAAsAAABvdXRzaWRlLnR4dHVuc2VsZWN0ZWQgY29udGVudFBLAQIUAxQAAAAAAMCwVV0dc+5tDgAAAA4AAAARAAAAAAAAAAAAAACAAQAAAABmb2xkZXIvc3RvcmVkLnR4dFBLAQIUAxQAAAAIAMCwVV12doVrIgAAAKQGAAAaAAAAAAAAAAAAAACAAT0AAABmb2xkZXIvbmVzdGVkL2RlZmxhdGVkLnR4dFBLAQIUAxQAAAAAAMCwVV0AAAAAAAAAAAAAAAANAAAAAAAAAAAAEAD9QZcAAABmb2xkZXIvZW1wdHkvUEsBAhQDFAAAAAAAwLBVXSQTAvcSAAAAEgAAAAsAAAAAAAAAAAAAAIABwgAAAG91dHNpZGUudHh0UEsFBgAAAAAEAAQA+wAAAP0AAAAAAA==', 'base64');
function extractArchive(badCrc = false, zip64 = false) {
  const end = extractZip.length - 22;
  const central = extractZip.readUInt32LE(end + 16);
  const footer = Buffer.from(extractZip.subarray(end));
  const offset = zip64 ? 5 * 1024 ** 3 : 64 * 1024 ** 2;
  let trailer;
  if (zip64) {
    const end64 = Buffer.alloc(56);
    end64.writeUInt32LE(0x06064b50,0); end64.writeBigUInt64LE(44n,4);
    end64.writeUInt16LE(45,12); end64.writeUInt16LE(45,14);
    end64.writeBigUInt64LE(4n,24); end64.writeBigUInt64LE(4n,32);
    end64.writeBigUInt64LE(BigInt(end-central),40); end64.writeBigUInt64LE(BigInt(offset),48);
    const locator=Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50,0); locator.writeBigUInt64LE(BigInt(offset+end-central),8); locator.writeUInt32LE(1,16);
    footer.fill(0xff,8,20); trailer=Buffer.concat([end64,locator,footer]);
  } else { footer.writeUInt32LE(offset,16); trailer=footer; }
  trailer.writeUInt16LE(65535,trailer.length-2);
  const metadata = Buffer.concat([extractZip.subarray(central,end),trailer,Buffer.alloc(65535,120)]);
  if (badCrc) metadata[16] ^= 1;
  return { offset, prefix: extractZip.subarray(0,central), metadata };
}
const members = extractArchive();
const badMembers = extractArchive(true);
const members64 = extractArchive(false,true);
http.createServer((req, res) => {
  const url = new URL(req.url, 'http://local');
  // ListObjectsV2 for the mobile browser. Navigate into reports/ before
  // making the same conditional reads exercised by the core tests.
  if (req.method === 'GET' && url.searchParams.get('list-type') === '2') {
    const prefix = url.searchParams.get('prefix') || '';
    const items = prefix === '' ? '<CommonPrefixes><Prefix>reports/</Prefix></CommonPrefixes>' :
      prefix === 'reports/' ? ['zip64.zip', 'changed.zip'].map(name => {
        const file = name === 'zip64.zip' ? zip64 : classic;
        return '<Contents><Key>reports/' + name + '</Key><LastModified>2025-01-01T00:00:00Z</LastModified><ETag>' +
          etag + '</ETag><Size>' + (file.offset + file.metadata.length) + '</Size></Contents>';
      }).join('') : '';
    res.writeHead(200, {'Content-Type': 'application/xml'}).end(
      '<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>bucket</Name><IsTruncated>false</IsTruncated>' + items + '</ListBucketResult>');
    return;
  }
  const key = url.pathname.split('/').pop();
  if (!['large.zip', 'zip64.zip', 'zip64-extra.zip', 'changed.zip', 'short.zip', 'members.zip', 'members64.zip', 'members-changed.zip', 'members-badcrc.zip'].includes(key)) {
    res.writeHead(501).end(); return;
  }
  const file = key === 'members64.zip' ? members64 : key === 'members-badcrc.zip' ? badMembers : key.startsWith('members') ? members : key === 'zip64-extra.zip' ? extendedZip64 : key === 'zip64.zip' ? zip64 : classic;
  const size = file.offset + file.metadata.length;
  const headers = {'Content-Length': size, ETag: etag, 'Accept-Ranges': 'bytes', 'Content-Type': 'application/zip'};
  if (req.method === 'HEAD') { res.writeHead(200, headers).end(); return; }
  if (req.method !== 'GET') { res.writeHead(501).end(); return; }
  if (req.headers['if-match'] !== etag || key === 'changed.zip') {
    res.writeHead(412, {'Content-Type': 'application/xml'}).end('<Error><Code>PreconditionFailed</Code></Error>'); return;
  }
  const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '');
  if (!range) { res.writeHead(400).end('Expected one bounded Range'); return; }
  const start = Number(range[1]), end = Number(range[2]);
  if (start > end || end >= size) { res.writeHead(416).end(); return; }
  if (key === 'members-changed.zip' && start < file.offset) {
    res.writeHead(412, {'Content-Type': 'application/xml'}).end('<Error><Code>PreconditionFailed</Code></Error>'); return;
  }
  // Preview fixtures reject all payload reads; extraction fixtures allow only
  // their real local headers/payloads and reject reads through the unused gap.
  const isPayload = start < file.offset;
  if ((isPayload && (!file.prefix || end >= file.prefix.length)) || end - start + 1 > 8 * 1024 ** 2) {
    res.writeHead(400).end('Preview requested payload or exceeded metadata budget'); return;
  }
  let body = isPayload ? file.prefix.subarray(start,end+1) : file.metadata.subarray(start - file.offset, end + 1 - file.offset);
  if (key === 'short.zip') body = body.subarray(0, body.length - 1);
  res.writeHead(206, {...headers, 'Content-Length': body.length, 'Content-Range': `bytes ${start}-${end}/${size}`}).end(body);
}).listen(process.env.PORT, process.env.ROAM_MOCK_BIND, () => {
  if (process.env.ROAM_MOCK_READY) require('fs').writeFileSync(process.env.ROAM_MOCK_READY, '', {flag:'wx'});
});
