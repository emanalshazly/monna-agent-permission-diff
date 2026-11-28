// Strict, bounded JSON parser with duplicate-key rejection and source locations.
// Error messages never include input values or keys.
export class ConfigError extends Error {}
export function parseConfig(source) {
  if (typeof source !== 'string' || source.length > 1000000) throw new ConfigError('Input must be JSON text of at most 1000000 characters.');
  let i = 0, nodes = 0;
  const locations = new Map(); const newlines = [-1];
  for (let n = 0; n < source.length; n++) if (source[n] === '\n') newlines.push(n);
  function where(index) {
    let lo=0,hi=newlines.length;
    while(lo+1<hi){const m=(lo+hi)>>1;if(newlines[m]<index)lo=m;else hi=m;}
    return {line:lo+1,column:index-newlines[lo]};
  }
  const error = (msg,at=i) => { const p=where(at); throw new ConfigError(`${msg} at line ${p.line}, column ${p.column}.`); };
  const ws = () => { while(/[\x20\t\r\n]/.test(source[i]??'!'))i++; };
  function str() {
    const start=i++;
    // Report a bad character or escape where it occurs, not after the string ends.
    while(i<source.length){const at=i,c=source[i++];if(c<'\x20'){i=at;error('Invalid JSON string');}if(c==='\\'){const e=source[i++];if(e==='u'?!/^[0-9a-fA-F]{4}$/.test(source.slice(i,i+4)):!'"\\/bfnrt'.includes(e??'x')){i=at;error('Invalid JSON string');}if(e==='u')i+=4;continue;}if(c==='"')return JSON.parse(source.slice(start,i));}
    error('Unterminated JSON string');
  }
  function value(pointer,depth) {
    if(depth>64 || ++nodes>50000)error('JSON complexity limit exceeded');
    ws();locations.set(pointer,where(i));const c=source[i];
    if(c==='"')return str();
    if(c==='{'){
      i++;ws();const obj=Object.create(null);if(source[i]==='}'){i++;return obj;}
      while(true){ws();if(source[i]!=='"')error('Expected object key');const keyStart=i;const key=str();if(Object.hasOwn(obj,key))error('Duplicate object key',keyStart);ws();const colon=i;if(source[i++]!==':')error('Expected colon',colon);obj[key]=value(pointer+'/'+key.replaceAll('~','~0').replaceAll('/','~1'),depth+1);ws();if(source[i]==='}'){i++;return obj;}const comma=i;if(source[i++]!==',')error('Expected comma',comma);}
    }
    if(c==='['){i++;ws();const arr=[];if(source[i]===']'){i++;return arr;}while(true){arr.push(value(pointer+'/'+arr.length,depth+1));ws();if(source[i]===']'){i++;return arr;}const comma=i;if(source[i++]!==',')error('Expected comma',comma);}}
    const match=/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(source.slice(i));
    if(!match)error('Invalid JSON value');const at=i;i+=match[0].length;const v=JSON.parse(match[0]);if(typeof v==='number'&&!Number.isFinite(v)){i=at;error('Non-finite number');}return v;
  }
  ws();const rootStart=i;const data=value('',0);ws();if(i!==source.length)error('Unexpected trailing content');
  if(!data||typeof data!=='object'||Array.isArray(data))error('Configuration root must be an object',rootStart);
  return {data,locations};
}
