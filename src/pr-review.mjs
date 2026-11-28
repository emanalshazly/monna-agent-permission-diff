import {spawnSync} from 'node:child_process';
import {compare,shouldFail} from './diff.mjs';

const shaPattern=/^[a-f0-9]{40}$/;
const supported=path=>/(^|\/)\.claude\/settings(?:\.local)?\.json$/.test(path)?'claude-settings':/(^|\/)(\.mcp\.json|\.cursor\/mcp\.json)$/.test(path)?'mcp':null;
const unsupported=path=>/(^|\/)(\.codex\/config\.toml|\.vscode\/mcp\.json|\.claude\/settings(?:\.local)?\.jsonc)$/.test(path);
function gitBytes(cwd,args,maxBuffer=4000000){
 const r=spawnSync('git',['--no-pager','--literal-pathspecs',...args],{cwd,encoding:null,timeout:20000,maxBuffer,env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0'}});
 if(r.status!==0||r.error)throw Error('Git objects unavailable or repository limit exceeded. Fetch full PR history and retry.');
 return r.stdout;
}
function git(cwd,args,maxBuffer=4000000){
 return new TextDecoder('utf-8',{fatal:true}).decode(gitBytes(cwd,args,maxBuffer));
}
// Changed paths are opaque identifiers that are only pattern-matched before
// any read. Decode each name on its own: a name that is not valid UTF-8 must
// not abort the whole review, but it is only ever matched, never read back,
// because its exact bytes cannot round-trip through a JavaScript string.
function changedPaths(cwd,mergeBase,head){
 const raw=gitBytes(cwd,['diff','--no-ext-diff','--no-textconv','--no-renames','--name-only','-z',mergeBase,head,'--']);
 // A leading BOM is part of a pathname, not an encoding marker to discard.
 const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
 return raw.toString('latin1').split('\0').filter(Boolean).map(chunk=>{
  const bytes=Buffer.from(chunk,'latin1');
  try{return {path:decoder.decode(bytes),exact:true};}catch{return {path:chunk,exact:false};}
 });
}
function blob(cwd,revision,path){
 const entry=git(cwd,['ls-tree','-z',revision,'--',path]).split('\0').filter(Boolean);
 if(!entry.length)return null;
 if(entry.length!==1)throw Error('Ambiguous tree entry.');
 const match=/^(100644|100755) blob ([a-f0-9]{40})\t/.exec(entry[0]);
 if(!match)throw Error('Configuration is not a regular Git blob.');
 const size=Number(git(cwd,['cat-file','-s',match[2]]).trim());
 if(!Number.isSafeInteger(size)||size>2000000)throw Error('Configuration exceeds the file limit.');
 return git(cwd,['cat-file','blob',match[2]],2000001);
}
export function reviewPR({cwd,base,head,repository,threshold='medium'}){
 if(!shaPattern.test(base)||!shaPattern.test(head)||!/^[-\w.]+\/[-\w.]+$/.test(repository))throw Error('Invalid commit or repository identity.');
 shouldFail({findings:[]},threshold);
 const bases=git(cwd,['merge-base','--all',base,head]).trim().split(/\s+/);
 if(bases.length!==1||!shaPattern.test(bases[0]))throw Error('PR does not have one unambiguous merge base.');
 const mergeBase=bases[0];
 const changed=changedPaths(cwd,mergeBase,head);
 const paths=changed.filter(({path})=>supported(path)||unsupported(path));
 if(paths.length>100)throw Error('More than 100 configuration files changed; split the review.');
 const files=paths.map(({path,exact})=>{
  const format=supported(path);
  if(!format)return {path,exact,status:'unsupported',reason:'Recognized configuration format is not supported. Review this file manually.'};
  if(!exact)return {path,exact,status:'error',reason:'Configuration path is not valid UTF-8 and cannot be read exactly. Review manually; no clean result is claimed.'};
  try{
   const before=blob(cwd,mergeBase,path),after=blob(cwd,head,path);
   const empty=format==='mcp'?' {"mcpServers":{}} ':'{}';
   return {path,exact,status:'compared',beforePresent:before!==null,afterPresent:after!==null,report:compare(before??empty,after??empty,{format})};
  }catch{return {path,exact,status:'error',reason:'Configuration could not be compared: invalid JSON, unsupported Git entry, unavailable object or input limit. Review manually; no clean result is claimed.'};}
 });
 const incomplete=files.some(f=>f.status!=='compared');
 const fail=files.some(f=>f.report&&shouldFail(f.report,threshold));
 const findings=files.reduce((n,f)=>n+(f.report?.findings.length??0),0);
 return {schema_version:'pr-review-1',repository,base,mergeBase,head,threshold,changedFileCount:changed.length,files,findings,
  verdict:incomplete?'incomplete':fail?'review_required':files.length?'below_review_threshold':'no_supported_config_changes',exitCode:incomplete?2:fail?1:0};
}
const actions={
 ALLOW_ADDED:['An additional allow rule may broaden authority.','Confirm the task needs this grant; narrow the rule before merging if not.'],
 DENY_REMOVED:['A previously declared prohibition was removed.','Restore the deny rule unless its removal is intentional and approved.'],
 ASK_REMOVED:['A declared human-approval checkpoint was removed.','Restore approval or document why unattended execution is acceptable.'],
 MODE_CHANGED:['The default approval mode changed; bypass mode can remove prompts.','Check the new mode and managed policy; require explicit owner approval for bypass.'],
 DIRECTORY_ADDED:['An additional directory entry may extend accessible scope.','Confirm ownership and necessity; prefer the narrowest directory.'],
 SERVER_ADDED:['A new MCP server configuration introduces another execution or remote-service boundary.','Verify the server source, version and required permissions before enabling it.'],
 COMMAND_CHANGED:['The configured executable changed.','Verify provenance and pin the intended executable; do not run it just to review this PR.'],
 ARGUMENTS_CHANGED:['Arguments can change executable behavior or access scope.','Inspect argument order and scope; reject unexplained execution or directory changes.'],
 ENDPOINT_CHANGED:['The remote service or routing target changed.','Verify destination ownership and authorization before sending data.'],
 ENVIRONMENT_CHANGED:['Environment changes can change identity, credentials or runtime behavior.','Review values privately; verify credential scope and avoid copying them into PR comments.'],
 HEADERS_CHANGED:['Headers can change the identity sent to the remote server.','Confirm the intended authentication scope privately.'],
 TRANSPORT_CHANGED:['Transport changes can alter connection and trust assumptions.','Confirm client support and the intended authenticated transport.'],
 ENABLEMENT_CHANGED:['A server enablement flag changed.','Verify client semantics and whether enabling or disabling the server is intentional.'],
 UNMODELED_CHANGE:['An unmodeled field changed; its security impact is unknown.','Inspect provider documentation and the source diff; obtain manual review.'],
};
const reduction=['ALLOW_REMOVED','DENY_ADDED','ASK_ADDED','DIRECTORY_REMOVED','SERVER_REMOVED'];
export function advice(code){return actions[code]??(reduction.includes(code)?['This is a potentially more restrictive declared configuration.','Confirm required workflows still work; other configuration layers may override this change.']:['A declared configuration field changed.','Inspect the source and confirm the change is intentional.']);}
export function prMarkdown(result){
 const encode=part=>encodeURIComponent(part).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
 // A non-exact path is a latin1 string whose code units are the raw filename
 // bytes; percent-encode those bytes themselves, not their UTF-8 form.
 const encodeRaw=part=>[...part].map(c=>c.charCodeAt(0)<128?encode(c):'%'+c.charCodeAt(0).toString(16).toUpperCase().padStart(2,'0')).join('');
 const url=(sha,path,line,exact=true)=>`https://github.com/${result.repository}/blob/${sha}/${path.split('/').map(exact?encode:encodeRaw).join('/')}#L${line}`;
 const lines=['# MONNA — Agent permission PR review','',`**${result.verdict}** · ${result.files.length} configuration files · ${result.findings} findings`,
 '',`Compared merge base \`${result.mergeBase}\` to PR head \`${result.head}\`.`,
 '',`Gate threshold: ${result.threshold}. This gate does not establish runtime safety.`,
 '', 'Configuration values are omitted. Source links intentionally identify repository files and lines.'];
 if(!result.files.length)lines.push('','No recognized configuration changes found. Other agent configurations and runtime behavior were not assessed.');
 result.files.forEach((file,i)=>{
  lines.push('',`## File ${i+1}`,`[Source file](${url(file.afterPresent===false?result.mergeBase:result.head,file.path,1,file.exact!==false)})`);
  if(file.status!=='compared'){lines.push('',`**Manual review required:** ${file.reason}`);return;}
  lines.push('',`Coverage: ${file.report.coverage.status}.`);
  if(!file.report.findings.length)lines.push('No declared changes in compared fields.');
  for(const f of file.report.findings){
   const [why,action]=advice(f.code);
   const before=file.beforePresent?`[Before L${f.evidence.before.line}](${url(result.mergeBase,file.path,f.evidence.before.line,file.exact!==false)})`:'Before: file absent (synthetic empty baseline)';
   const after=file.afterPresent?`[After L${f.evidence.after.line}](${url(result.head,file.path,f.evidence.after.line,file.exact!==false)})`:'After: file removed (synthetic empty state)';
   lines.push('',`### ${f.severity.toUpperCase()} · ${f.code}`,`${before} → ${after}`,'',`Why review: ${why}`,'',`Action: ${action}`);
  }
 });
 lines.push('','## Boundaries','No PR code, agent, MCP server or configuration command was executed by this reviewer. No files were rewritten. This is a static declared-change review, not effective-policy merging or a vulnerability verdict. Renames are reviewed as deletion plus addition. Unsupported recognized formats and read errors fail the gate as incomplete.');
 return lines.join('\n')+'\n';
}
