"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import UploadZone from "./UploadZone";
import SimpleTimeline from "./SimpleTimeline";
import TimeField from "./TimeField";
import {createHistory,editReducer,type EditAction,type EditDecisions} from "@/lib/editable-project";
import {deleteSavedProject,listSavedProjects,loadSavedProject,saveProject,type SavedProject,type SavedProjectSummary} from "@/lib/project-history";
import {simpleDecisions,usesExtendedTools} from "@/lib/simple-project";
import {formatTime,mapCuesToOutput,validateRange,validateSequence} from "@/lib/timing";
import {parseCaptions,serializeCaptions,serializeSubRip,isSubtitleInterval,type CaptionCue} from "@/lib/captions";
import {probeMedia,validateOutput,lastIncludedFrame,type MediaMetadata} from "@/lib/media";
import {outputSpec,outputFileName,DEFAULT_EXPORT_PREFERENCES} from "@/lib/output-spec";
import {analyzeScenes} from "@/lib/scene-analysis";
import {cutsFromLegacy,mergeSceneScan} from "@/lib/scene-tools";
import {processLocally,transcribeLocally} from "@/lib/local-processing";
import {createBackup,backupBlob,projectFileStem} from "@/lib/portable-project";
import {projectEditedAt,recentProjects as sortedProjects} from "@/lib/home-projects";

const empty=():EditDecisions=>({ranges:[],captions:[],sceneMarkers:[],scenesDetected:false,includeSceneDetection:false});
type Output={start:number;end:number;blob:Blob;url:string;revision:number;id:string;duration:number;vtt:string|null;name:string;metadata?:MediaMetadata;settings:NonNullable<SavedProject["exportSettings"]>};
type Work="checking"|"opening"|"cuts"|"captions"|"processing"|"backup"|null;
export default function SimpleEditor(){
 const [file,setFile]=useState<File|null>(null),[sourceUrl,setSourceUrl]=useState<string|null>(null),[media,setMedia]=useState<MediaMetadata|null>(null);
 const [identity,setIdentity]=useState<{id:string;createdAt:number;original:boolean}|null>(null),[loaded,setLoaded]=useState<SavedProject|null>(null);
 const [history,setHistory]=useState(()=>createHistory(empty())),historyRef=useRef(history);
 const [result,setResult]=useState<Output|null>(null),[work,setWork]=useState<Work>(null),[message,setMessage]=useState(""),[error,setError]=useState("");
 const [includeCaptions,setIncludeCaptions]=useState(false),[snap,setSnap]=useState(false),[currentTime,setCurrentTime]=useState(0);
 const [projects,setProjects]=useState<SavedProjectSummary[]>([]),[historyState,setHistoryState]=useState<"loading"|"ready"|"failed">("loading"),[historyMessage,setHistoryMessage]=useState("");
 const [saveStatus,setSaveStatus]=useState(""),[saved,setSaved]=useState<{id:string;revision:number;output:Output|null;includeCaptions:boolean}|null>(null),[saveAttempt,setSaveAttempt]=useState(0);
 const video=useRef<HTMLVideoElement>(null),selection=useRef(false),seekRequest=useRef(0),mounted=useRef(true),generation=useRef(0),activeId=useRef<string|null>(null);
 const operation=useRef<AbortController|null>(null),saveQueue=useRef<Promise<void>>(Promise.resolve()),persistRef=useRef<()=>Promise<void>>(async()=>{});
 const busy=work!==null,blocked=Boolean(loaded&&usesExtendedTools(loaded)),edits=history.present,range=edits.ranges[0],start=range?.start??0,end=range?.end??0,duration=media?.duration??0;
 const cues=edits.captions,cuts=edits.sceneMarkers;
 const send=useCallback((action:EditAction)=>{const next=editReducer(historyRef.current,action);historyRef.current=next;setHistory(next);},[]);
 const change=useCallback((value:EditDecisions,action:string,group?:string)=>send({type:"edit",value,action,group}),[send]);
 const refresh=useCallback(async()=>{
  try{const values=await listSavedProjects();if(mounted.current){setProjects(sortedProjects(values));setHistoryState("ready");setHistoryMessage("");}}
  catch(error){if(mounted.current){setHistoryState("failed");setHistoryMessage(error instanceof Error?error.message:"Saved projects could not be loaded.");}}
 },[]);
 const snapshot=useCallback(():SavedProject|null=>{
  if(!file||!identity||!media||!range||blocked)return null;
  return {...loaded,id:identity.id,createdAt:identity.createdAt,updatedAt:Date.now(),title:loaded?.title??file.name,fileName:file.name,schemaVersion:2,
   sourceVideo:file,sourceIsExport:!identity.original,sourceDuration:media.duration,sourceBytes:file.size,rangeId:range.id,ranges:edits.ranges,trimStart:range.start,trimEnd:range.end,
   captions:edits.captions,captionsVtt:edits.captions.length?serializeCaptions(edits.captions):null,captionTimebase:"source",sceneMarkers:edits.sceneMarkers,markerTimebase:"source",sceneCuts:edits.sceneCuts,sceneAnalysis:edits.sceneAnalysis,sceneDetectionSucceeded:edits.scenesDetected,includeSceneDetection:edits.includeSceneDetection,includeCaptions,
   revision:history.revision,video:result?.blob,exportRevision:result?.revision,exportId:result?.id,outputBytes:result?.blob.size,exportSettings:result?.settings,exportMetadata:result?.metadata,
   exportCaptionsVtt:result?.vtt??null,exportTrimStart:result?.start,exportTrimEnd:result?.end,duration:result?.duration??range.end-range.start};
 },[file,identity,media,range,blocked,loaded,edits,includeCaptions,history.revision,result]);
 const persist=useCallback(async()=>{
  const project=snapshot();if(!project)return;
  if(mounted.current)setSaveStatus("Saving…");
  const pending=saveQueue.current.catch(()=>{}).then(()=>saveProject(project));saveQueue.current=pending;
  try{await pending;if(mounted.current&&activeId.current===project.id){setSaved({id:project.id,revision:project.revision??0,output:result,includeCaptions});setSaveStatus("Saved in this browser");await refresh();}}
  catch(error){if(mounted.current&&activeId.current===project.id)setSaveStatus("Save failed — keep this tab open");throw error;}
 },[snapshot,result,refresh,includeCaptions]);
 useEffect(()=>{persistRef.current=persist;},[persist]);
 useEffect(()=>{const timer=setTimeout(()=>void persist().catch(error=>{if(mounted.current)setHistoryMessage(error instanceof Error?error.message:"Local saving failed.");}),600);return()=>clearTimeout(timer);},[persist,saveAttempt]);
 const invalidate=useCallback(()=>{generation.current++;operation.current?.abort();},[]);
 useEffect(()=>{mounted.current=true;queueMicrotask(()=>{if(mounted.current)void refresh();});const flush=()=>{if(document.visibilityState==="hidden")void persistRef.current().catch(()=>{});};document.addEventListener("visibilitychange",flush);return()=>{mounted.current=false;invalidate();document.removeEventListener("visibilitychange",flush);void persistRef.current().catch(()=>{});};},[refresh,invalidate]);
 useEffect(()=>()=>{if(sourceUrl)URL.revokeObjectURL(sourceUrl);},[sourceUrl]);
 useEffect(()=>()=>{if(result)URL.revokeObjectURL(result.url);},[result]);
 const sourceCaptions=cues.length?"data:text/vtt;charset=utf-8,"+encodeURIComponent(serializeCaptions(cues)):undefined;
 const outputCues=mapCuesToOutput(cues,edits.ranges).filter(cue=>cue.text.trim()&&isSubtitleInterval(cue.start,cue.end));
 const valid=Boolean(media&&range&&!validateRange(start,end,duration,media.frameRate));
 function begin(kind:Work){operation.current?.abort();const job={id:++generation.current,controller:new AbortController()};operation.current=job.controller;setWork(kind);setError("");return job;}
 function current(job:{id:number;controller:AbortController}){return mounted.current&&generation.current===job.id&&!job.controller.signal.aborted;}
 function finish(job:{id:number;controller:AbortController}){if(current(job)){setWork(null);operation.current=null;}}
 function cancel(){generation.current++;operation.current?.abort();operation.current=null;setWork(null);setMessage("Cancelled. Your source, caption edits and previous export are preserved.");}
 function seek(time:number){seekRequest.current++;selection.current=false;if(video.current)video.current.currentTime=Math.max(0,Math.min(duration,time));}
 async function openFile(selected:File,original=true){
  const job=begin("checking"),id=crypto.randomUUID();activeId.current=id;seekRequest.current++;selection.current=false;
  // Called only by upload/copy events; project creation time is not computed during rendering.
  // eslint-disable-next-line react-hooks/purity
  setLoaded(null);setIdentity({id,createdAt:Date.now(),original});setFile(selected);setSourceUrl(URL.createObjectURL(selected));setMedia(null);setResult(null);setSaved(null);setCurrentTime(0);setIncludeCaptions(false);setSnap(false);send({type:"reset",value:empty()});setMessage("Checking the video…");setHistoryMessage("");
  try{const info=await probeMedia(selected,job.controller.signal);if(!current(job))return;setMedia(info);send({type:"reset",value:{...empty(),ranges:[{id:crypto.randomUUID(),sourceId:id,start:0,end:info.duration}]}});setMessage("");}
  catch(error){if(current(job))setError(error instanceof Error?error.message:"This video could not be read.");}
  finally{finish(job);}
 }
 async function openProject(summary:SavedProjectSummary){
  const job=begin("opening");setMessage("Opening saved project…");
  try{
   await saveQueue.current.catch(()=>{});const project=await loadSavedProject(summary.id);job.controller.signal.throwIfAborted();const blob=project.sourceVideo??project.video;if(!blob)throw Error("The saved media is missing. Choose its source video to start a new project.");
   const info=await probeMedia(blob,job.controller.signal);if(!current(job))return;const original=Boolean(project.sourceVideo)&&!project.sourceIsExport,decisions=simpleDecisions(project,info.duration,original),invalid=validateSequence(decisions.ranges,project.id,info.duration,info.frameRate);if(invalid)throw Error(invalid);
   const source=new File([blob],project.fileName,{type:blob.type});activeId.current=project.id;seekRequest.current++;selection.current=false;setLoaded(project);setFile(source);setSourceUrl(URL.createObjectURL(source));setMedia(info);setIdentity({id:project.id,createdAt:project.createdAt,original});setSaved(null);setCurrentTime(0);setSnap(false);setIncludeCaptions(Boolean(project.includeCaptions));send({type:"reset",value:decisions,revision:project.revision??0});
   const settings=project.exportSettings??{width:info.width,height:info.height,audio:info.hasAudio,timing:"source" as const,captions:"sidecar" as const,processor:"automatic" as const};
   setResult(project.video?{start:project.exportTrimStart??decisions.ranges[0].start,end:project.exportTrimEnd??decisions.ranges[0].end,blob:project.video,url:URL.createObjectURL(project.video),revision:project.exportRevision??0,id:project.exportId??project.id+"-legacy",duration:project.duration,vtt:project.exportCaptionsVtt??null,name:settings.fileName??outputFileName(project.fileName.replace(/\.[^.]+$/,""),DEFAULT_EXPORT_PREFERENCES),metadata:project.exportMetadata,settings}:null);
   setSaveStatus("Saved in this browser");setMessage(original?"":"This older project uses its saved export as the source. The original footage was not retained.");
  }catch(error){if(current(job)){setError(error instanceof Error?error.message:"Project could not be opened.");setMessage("");}}
  finally{finish(job);}
 }
 async function newVideo(){try{await persist();}catch(error){setError(error instanceof Error?error.message:"Save failed. Download your source and export before leaving.");return;}cancel();activeId.current=null;setFile(null);setSourceUrl(null);setMedia(null);setIdentity(null);setLoaded(null);setResult(null);setSaved(null);setMessage("");setError("");setHistoryMessage("");send({type:"reset",value:empty()});void refresh();}
 async function scan(job:{id:number;controller:AbortController},decisions:EditDecisions,replace=false){
  if(!file||!media||!identity)throw Error("Choose a video first.");
  const found=await analyzeScenes(file,identity.id,media.duration,0,media.duration,{mode:"quick",sensitivity:"balanced",scope:"source"},text=>{if(current(job))setMessage(text);},job.controller.signal);if(!current(job))throw new DOMException("Cancelled","AbortError");
  const merged=mergeSceneScan(decisions.sceneCuts??cutsFromLegacy(decisions.sceneMarkers),found.cuts,0,found.analysis.coverageEnd,replace,decisions.dismissedCuts);
  const next={...decisions,sceneMarkers:merged.map(cut=>cut.time),sceneCuts:merged,sceneAnalysis:found.analysis,scenesDetected:found.analysis.complete,includeSceneDetection:true};
  change(next,"Detect cuts");setMessage(found.cuts.length+" likely cuts found."+(found.analysis.complete?"":" Partial scan; only part of the video was checked."));return next;
 }
 async function detect(){if(!file||!media||blocked)return;if(cuts.length&&!window.confirm("Rescan and replace the existing cut markers? Undo can restore them."))return;const job=begin("cuts");try{await scan(job,historyRef.current.present,true);}catch(error){if(current(job))setError(error instanceof Error?error.message:"Cut detection failed.");}finally{finish(job);}}
 async function recognize(job:{id:number;controller:AbortController},decisions:EditDecisions){
  if(!file||!media)throw Error("Choose a video first.");if(!media.hasAudio)throw Error("This video has no audio track.");
  const range=decisions.ranges[0],vtt=await transcribeLocally(file,range.start,range.end,text=>{if(current(job))setMessage(text);},job.controller.signal);if(!current(job))throw new DOMException("Cancelled","AbortError");
  const captions=parseCaptions(vtt).map(cue=>({...cue,start:cue.start+range.start,end:cue.end+range.start}));const next={...decisions,captions};change(next,"Generate captions");return next;
 }
 async function regenerate(){if(blocked||!file||!media)return;if(cues.length&&!window.confirm("Replace your current captions with a new transcription? Undo can restore your wording."))return;const job=begin("captions");try{const next=await recognize(job,historyRef.current.present);setMessage(next.captions.length+" captions ready to review.");}catch(error){if(current(job))setError((error instanceof Error?error.message:"Transcription failed.")+" Existing captions are preserved.");}finally{finish(job);}}
 async function processVideo(){
  if(!file||!media||!identity||blocked||!valid)return;
  if(media.hdr&&(start!==0||end!==media.duration)){setError("HDR trimming is unavailable until color-preserving rendering is verified. The original source is still available to download.");return;}
  const job=begin("processing"),warnings:string[]=[];let decisions=historyRef.current.present;
  try{
   if(decisions.includeSceneDetection&&!decisions.scenesDetected){try{decisions=await scan(job,decisions);}catch(error){job.controller.signal.throwIfAborted();warnings.push("Cut detection: "+(error instanceof Error?error.message:"unavailable"));}}
   if(includeCaptions&&!decisions.captions.length){try{decisions=await recognize(job,decisions);}catch(error){job.controller.signal.throwIfAborted();warnings.push("Captions: "+(error instanceof Error?error.message:"unavailable"));}}
   if(!current(job))return;const selected=decisions.ranges[0],revision=historyRef.current.revision,spec=outputSpec(media.width,media.height,media.hasAudio);
   const processed=await processLocally(file,selected.start,selected.end,(_phase,_status,text)=>{if(current(job))setMessage(text);},{sourceDuration:media.duration,sceneDetection:false,captions:false,ranges:[selected],outputSpec:spec,signal:job.controller.signal});
   if(!current(job))return;setMessage("Checking the exported video…");const measured=await validateOutput(processed.video,{...media,width:spec.width,height:spec.height,hasAudio:spec.audio},selected.end-selected.start,job.controller.signal);if(!current(job))return;
   const delivered=mapCuesToOutput(decisions.captions,[selected]).filter(cue=>cue.text.trim()&&isSubtitleInterval(cue.start,cue.end)),name=outputFileName(file.name.replace(/\.[^.]+$/,""),loaded?.exportPreferences??DEFAULT_EXPORT_PREFERENCES);
   setResult({start:selected.start,end:selected.end,blob:processed.video,url:URL.createObjectURL(processed.video),revision,id:crypto.randomUUID(),duration:measured.duration,vtt:delivered.length?serializeCaptions(delivered):null,name,metadata:measured,settings:{width:measured.width,height:measured.height,audio:measured.hasAudio,timing:"source",captions:"sidecar",processor:"automatic",fileName:name}});
   setMessage("Export ready."+(warnings.length?" "+warnings.join(" · "):""));
  }catch(error){if(current(job))setError((error instanceof Error?error.message:"Processing failed.")+" Your previous export is preserved.");}
  finally{finish(job);}
 }
 async function backup(){
  if(!file||!media||!loaded)return;const job=begin("backup");
  try{const manifest=await createBackup(loaded,historyRef.current.present,media,file,job.controller.signal,progress=>{if(current(job))setMessage("Preparing backup… "+Math.round(progress*100)+"%");});if(!current(job))return;const blob=backupBlob(manifest,file,loaded.mediaAssets),url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download=projectFileStem(loaded.title??loaded.fileName)+".cutmark";a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);setMessage("Full project backup download started.");}
  catch(error){if(current(job))setError(error instanceof Error?error.message:"The backup could not be made. The saved project is unchanged.");}finally{finish(job);}
 }
 function changeRange(start:number,end:number){if(!range||blocked)return;change({...historyRef.current.present,ranges:[{...range,start,end}]},"Change trim");}
 function patchCue(id:number,patch:Partial<CaptionCue>,typing=false){change({...historyRef.current.present,captions:historyRef.current.present.captions.map(cue=>cue.id===id?{...cue,...patch}:cue)},typing?"Edit caption text":"Adjust caption",typing?"caption-"+id:undefined);}
 function addCue(){const playhead=video.current?.currentTime??0,start=Math.max(0,Math.min(duration-.001,playhead)),id=Math.max(0,...cues.map(cue=>cue.id))+1;change({...historyRef.current.present,captions:[...cues,{id,start,end:Math.min(duration,start+2),text:"New caption"}]},"Add caption");}
 function jumpCut(direction:-1|1){const t=video.current?.currentTime??0,sorted=[...cuts].sort((a,b)=>a-b),point=direction===1?sorted.find(cut=>cut>t+.000001):sorted.reverse().find(cut=>cut<t-.000001);if(point!==undefined)seek(point);}
 async function inspectEnd(){if(!file)return;const ticket=++seekRequest.current,sourceGeneration=generation.current;const point=await lastIncludedFrame(file,end).catch(()=>null);if(ticket===seekRequest.current&&sourceGeneration===generation.current)seek(Math.max(start,point??end-1/(media?.frameRate??30)));}
 const displayedSave=blocked?"Saved project kept unchanged":saveStatus.startsWith("Save failed")||saveStatus==="Saving…"?saveStatus:saved&&saved.id===identity?.id&&saved.revision===history.revision&&saved.output===result&&saved.includeCaptions===includeCaptions?"Saved in this browser":file&&media?"Changes waiting to save…":saveStatus;
 return <section className="basic-editor" aria-label="Video editor" tabIndex={0} onKeyDown={event=>{if(event.target instanceof HTMLElement&&event.target.closest("input,textarea,select,video,button,a,summary"))return;if(busy||blocked)return;if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==="z"){event.preventDefault();send({type:event.shiftKey?"redo":"undo"});}}}>
  <header className="basic-editor-header"><div><h2>{file?loaded?.title??file.name:"New project"}</h2><p role="status">{file?displayedSave:"Import a video to begin"}</p></div>{file&&<button type="button" className="basic-button" disabled={busy} onClick={()=>void newVideo()}>New video</button>}</header>
  {!file?<><UploadZone disabled={busy} onFileSelected={source=>void openFile(source)}/>
   {(message||error)&&<p className="basic-message" role={error?"alert":"status"}>{error||message}</p>}{busy&&<button type="button" className="basic-button" onClick={cancel}>Cancel</button>}
   <section className="basic-recent" aria-label="Recent projects"><h2>Recent projects</h2><p>Saved in this browser. Keep a separate copy of your source and exports.</p>
    {historyState==="loading"?<p role="status">Loading saved projects…</p>:historyState==="failed"?<div role="alert"><p>{historyMessage}</p><button type="button" className="basic-button" onClick={()=>void refresh()}>Retry saved projects</button></div>:!projects.length?<p>Your saved projects will appear here.</p>:<ul>{projects.map(project=><li key={project.id}><div><strong>{project.title??project.fileName}</strong><span>{projectEditedAt(project)?new Date(projectEditedAt(project)).toLocaleDateString():"Saved project"}</span></div><button type="button" className="basic-button" disabled={busy} aria-label={"Open project: "+(project.title??project.fileName)} onClick={()=>void openProject(project)}>Open project</button><button type="button" className="basic-text-button" disabled={busy} aria-label={"Delete project: "+(project.title??project.fileName)} onClick={async()=>{if(!window.confirm("Delete this project from this browser? Your original file on disk is not deleted."))return;try{await deleteSavedProject(project.id);await refresh();}catch(error){setHistoryMessage(error instanceof Error?error.message:"Deletion failed.");setHistoryState("failed");}}}>Delete</button></li>)}</ul>}
   </section></>:<div className="basic-editor-grid"><div className="basic-edit-column">
    {blocked&&<section className="basic-preserved" role="status"><h3>This project is kept unchanged.</h3><p>It uses tools outside the original editor. Start a separate simple edit from its stored source, or download a full backup of the saved decisions.</p><div><button type="button" className="basic-button" disabled={busy} onClick={()=>void openFile(file,identity?.original??true)}>Start a simple copy</button><button type="button" className="basic-button" disabled={busy} onClick={()=>void backup()}>Download full project backup</button></div></section>}
    <video key={sourceUrl} ref={video} aria-label="Video preview" src={sourceUrl??undefined} controls playsInline preload="metadata" className="basic-video"
     onTimeUpdate={event=>{const element=event.currentTarget;setCurrentTime(element.currentTime);if(selection.current&&element.currentTime>=end){element.pause();selection.current=false;}}}
     onPause={()=>{selection.current=false;}} onError={()=>{setError("This browser cannot preview the source codec. Your original source remains available.");}}>
     {sourceCaptions&&<track key={sourceCaptions} src={sourceCaptions} kind="captions" srcLang="und" label="Edited captions" default/>}
    </video>
    <div className="basic-preview-actions"><button type="button" className="basic-button" disabled={busy||!media} onClick={()=>seek(0)}>Start</button><button type="button" className="basic-button" disabled={busy||!media} onClick={()=>seek(start)}>Left cut</button><button type="button" className="basic-button" disabled={busy||!media} onClick={()=>void inspectEnd()}>Right cut</button><button type="button" className="basic-button" disabled={busy||!valid} onClick={()=>{if(video.current){video.current.currentTime=start;selection.current=true;void video.current.play().catch(()=>setError("Press play on the video to preview the selection."));}}}>Preview selection</button><span className="basic-mono">{formatTime(currentTime)}</span></div>
    <SimpleTimeline key={identity?.id} duration={duration} start={start} end={end} currentTime={currentTime} videoRef={video} frameRate={media?.frameRate??null} cuts={cuts} snap={snap} disabled={busy||blocked||!media} onChange={changeRange} onSeek={seek}/>
    <div className="basic-cuts"><button type="button" className="basic-button" disabled={busy||blocked||!media} onClick={()=>void detect()}>{edits.scenesDetected?"Rescan cuts":"Detect cuts"}</button><button type="button" className="basic-button" aria-label="Jump to previous scene cut" disabled={busy||!cuts.length} onClick={()=>jumpCut(-1)}>← Cut</button><button type="button" className="basic-button" aria-label="Jump to next scene cut" disabled={busy||!cuts.length} onClick={()=>jumpCut(1)}>Cut →</button><label><input type="checkbox" checked={snap} disabled={busy||!cuts.length} onChange={event=>setSnap(event.target.checked)}/>Snap to cuts</label><span>{cuts.length?cuts.length+" likely scene changes":""}</span></div>
    <section className="basic-processing" aria-label="Optional processing"><div className="basic-section-heading"><h2>Optional processing</h2><p>Off by default</p></div><div className="basic-options"><label><input type="checkbox" checked={edits.includeSceneDetection} disabled={busy||blocked||!media} onChange={event=>change({...historyRef.current.present,includeSceneDetection:event.target.checked},"Change scene detection")}/><span><strong>Detect scene changes</strong><small>Find likely cuts in the source video.</small></span></label><label><input type="checkbox" checked={includeCaptions} disabled={busy||blocked||!media?.hasAudio} onChange={event=>setIncludeCaptions(event.target.checked)}/><span><strong>Generate captions</strong><small>English speech, processed on this device.</small></span></label></div><p>{media&&!media.hasAudio?"This video has no audio track. Trimming and export still work.":"The English speech model downloads on first use. Caption edits are kept on later exports."}</p></section>
    <div className="basic-export"><button type="button" className="basic-primary" disabled={busy||blocked||!valid} onClick={()=>void processVideo()}>{work==="processing"?"Processing…":"Process video"}</button>{result&&<a className="basic-button" href={result.url} download={result.name}>MP4</a>}{!blocked&&outputCues.length>0&&<a className="basic-button" href={"data:application/x-subrip;charset=utf-8,"+encodeURIComponent(serializeSubRip(outputCues))} download={projectFileStem(file.name.replace(/\.[^.]+$/,""))+"-captions.srt"}>Subtitles (.srt)</a>}{busy&&<button type="button" className="basic-button" onClick={cancel}>Cancel</button>}{(history.past.length>0||history.future.length>0)&&<div className="basic-undo"><button type="button" className="basic-text-button" disabled={busy||!history.past.length||blocked} onClick={()=>send({type:"undo"})}>Undo</button><button type="button" className="basic-text-button" disabled={busy||!history.future.length||blocked} onClick={()=>send({type:"redo"})}>Redo</button></div>}</div>
    {(message||error)&&<p className={"basic-message"+(error?" is-error":"")} role={error?"alert":"status"}>{error||message}</p>}
    {saveStatus.startsWith("Save failed")&&<div className="basic-message" role="alert"><p>{historyMessage||"Browser storage could not save your work. Keep this tab open and download your source and export."}</p><button type="button" className="basic-button" onClick={()=>setSaveAttempt(value=>value+1)}>Retry save</button></div>}
    {result&&<details className="basic-output-review"><summary>Review exported video{result.revision!==history.revision?" · earlier export":""}</summary><video src={result.url} controls preload="metadata" aria-label="Exported video" className="basic-video">{result.vtt&&<track src={"data:text/vtt;charset=utf-8,"+encodeURIComponent(result.vtt)} kind="captions" srcLang="und" label="Export captions" default/>}</video></details>}
    {!blocked&&(cues.length>0||includeCaptions)&&<section className="basic-captions" aria-label="Caption editor"><div className="basic-section-heading"><h2>Captions</h2><button type="button" className="basic-button" disabled={busy||!media} onClick={addCue}>Add caption</button></div><p>Edit the words and source times below. Captions download as subtitle files; they are not burned into the MP4.</p>{!cues.length?<p>Process the video to generate captions, or add one yourself.</p>:<><div className="basic-caption-list">{cues.map(cue=><article key={cue.id} aria-label={"Caption "+cue.id}><div className="basic-cue-heading"><button type="button" className="basic-text-button basic-mono" onClick={()=>seek(cue.start)}>{formatTime(cue.start,2)}</button><button type="button" className="basic-text-button" aria-label={"Remove caption "+cue.id} disabled={busy} onClick={()=>change({...historyRef.current.present,captions:cues.filter(item=>item.id!==cue.id)},"Remove caption")}>Remove</button></div><textarea aria-label={"Caption "+cue.id+" text"} value={cue.text} disabled={busy} onChange={event=>patchCue(cue.id,{text:event.target.value},true)} rows={2}/><div className="basic-times"><label>In<TimeField value={cue.start} label={"Caption "+cue.id+" start time"} disabled={busy} validate={value=>validateRange(value,cue.end,duration)??(isSubtitleInterval(value,cue.end)?null:"Keep at least one millisecond between caption times.")} onCommit={value=>patchCue(cue.id,{start:value})}/></label><label>Out<TimeField value={cue.end} label={"Caption "+cue.id+" end time"} disabled={busy} validate={value=>validateRange(cue.start,value,duration)??(isSubtitleInterval(cue.start,value)?null:"Keep at least one millisecond between caption times.")} onCommit={value=>patchCue(cue.id,{end:value})}/></label></div></article>)}</div><button type="button" className="basic-button" disabled={busy||!media?.hasAudio} onClick={()=>void regenerate()}>Regenerate captions</button></>}</section>}
   </div><aside className="basic-details" aria-label="Clip details"><h2>Clip details</h2><dl><div><dt>File</dt><dd>{file.name}</dd></div><div><dt>Duration</dt><dd>{duration?formatTime(duration):"Checking…"}</dd></div><div><dt>Selected</dt><dd>{valid?formatTime(end-start):"—"}</dd></div><div><dt>Scene changes</dt><dd>{cuts.length||"—"}</dd></div><div><dt>Captions</dt><dd>{cues.length||"Not generated"}</dd></div></dl><h3>Local processing</h3><p>Your video stays on this device. The speech model downloads from Hugging Face on first use.</p><a href={sourceUrl??undefined} download={file.name}>{identity?.original?"Download original source":"Download saved source"}</a>{media?.hdr&&<p>This source has HDR or wide-color metadata. Only an unchanged full-source export is supported.</p>}</aside></div>}
 </section>;
}
