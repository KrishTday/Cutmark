"use client";
import {useCallback,useEffect,useMemo,useRef,useState,type CSSProperties} from "react";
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
type PanelTab="clips"|"effects"|"captions";
type EffectState={brightness:number;contrast:number;saturate:number;warmth:number;blur:number;scale:number;rotate:number;speed:number};

const DEFAULT_FX:EffectState={brightness:100,contrast:100,saturate:100,warmth:0,blur:0,scale:100,rotate:0,speed:1};
const FX_PRESETS:{name:string;fx:Partial<EffectState>}[]=[
 {name:"Clean",fx:{brightness:100,contrast:100,saturate:100,warmth:0,blur:0}},
 {name:"Cinema",fx:{brightness:96,contrast:118,saturate:88,warmth:8,blur:0}},
 {name:"Moody",fx:{brightness:88,contrast:124,saturate:74,warmth:0,blur:0}},
 {name:"B&W",fx:{brightness:102,contrast:122,saturate:0,warmth:0,blur:0}},
 {name:"Warm",fx:{brightness:104,contrast:106,saturate:112,warmth:26,blur:0}},
 {name:"Crisp",fx:{brightness:102,contrast:116,saturate:118,warmth:0,blur:0}},
];
const ACCEPTED_TYPES=["video/mp4","video/quicktime","video/webm","video/x-matroska"];

export default function SimpleEditor(){
 const [file,setFile]=useState<File|null>(null),[sourceUrl,setSourceUrl]=useState<string|null>(null),[media,setMedia]=useState<MediaMetadata|null>(null);
 const [identity,setIdentity]=useState<{id:string;createdAt:number;original:boolean}|null>(null),[loaded,setLoaded]=useState<SavedProject|null>(null);
 const [history,setHistory]=useState(()=>createHistory(empty())),historyRef=useRef(history);
 const [result,setResult]=useState<Output|null>(null),[work,setWork]=useState<Work>(null),[message,setMessage]=useState(""),[error,setError]=useState("");
 const [includeCaptions,setIncludeCaptions]=useState(false),[snap,setSnap]=useState(true),[currentTime,setCurrentTime]=useState(0),[isPlaying,setIsPlaying]=useState(false);
 const [projects,setProjects]=useState<SavedProjectSummary[]>([]),[historyState,setHistoryState]=useState<"loading"|"ready"|"failed">("loading"),[historyMessage,setHistoryMessage]=useState("");
 const [saveStatus,setSaveStatus]=useState(""),[saved,setSaved]=useState<{id:string;revision:number;output:Output|null;includeCaptions:boolean}|null>(null);
 const [tab,setTab]=useState<PanelTab>("clips"),[dragging,setDragging]=useState(false);
 const [fx,setFx]=useState<EffectState>(DEFAULT_FX);
 const video=useRef<HTMLVideoElement>(null),fileInput=useRef<HTMLInputElement>(null),selection=useRef(false),seekRequest=useRef(0),mounted=useRef(true),generation=useRef(0),activeId=useRef<string|null>(null);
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
  try{await pending;if(mounted.current&&activeId.current===project.id){setSaved({id:project.id,revision:project.revision??0,output:result,includeCaptions});setSaveStatus("Saved");await refresh();}}
  catch(error){if(mounted.current&&activeId.current===project.id)setSaveStatus("Save failed");throw error;}
 },[snapshot,result,refresh,includeCaptions]);
 useEffect(()=>{persistRef.current=persist;},[persist]);
 useEffect(()=>{const timer=setTimeout(()=>void persist().catch(error=>{if(mounted.current)setHistoryMessage(error instanceof Error?error.message:"Local saving failed.");}),600);return()=>clearTimeout(timer);},[persist]);
 const invalidate=useCallback(()=>{generation.current++;operation.current?.abort();},[]);
 useEffect(()=>{mounted.current=true;queueMicrotask(()=>{if(mounted.current)void refresh();});const flush=()=>{if(document.visibilityState==="hidden")void persistRef.current().catch(()=>{});};document.addEventListener("visibilitychange",flush);return()=>{mounted.current=false;invalidate();document.removeEventListener("visibilitychange",flush);void persistRef.current().catch(()=>{});};},[refresh,invalidate]);
 useEffect(()=>()=>{if(sourceUrl)URL.revokeObjectURL(sourceUrl);},[sourceUrl]);
 useEffect(()=>()=>{if(result)URL.revokeObjectURL(result.url);},[result]);
 useEffect(()=>{if(video.current)video.current.playbackRate=fx.speed;},[fx.speed,sourceUrl]);

 const sourceCaptions=cues.length?"data:text/vtt;charset=utf-8,"+encodeURIComponent(serializeCaptions(cues)):undefined;
 const outputCues=mapCuesToOutput(cues,edits.ranges).filter(cue=>cue.text.trim()&&isSubtitleInterval(cue.start,cue.end));
 const valid=Boolean(media&&range&&!validateRange(start,end,duration,media.frameRate));
 const fxStyle=useMemo<CSSProperties>(()=>({
  filter:`brightness(${fx.brightness}%) contrast(${fx.contrast}%) saturate(${fx.saturate}%) sepia(${fx.warmth}%) blur(${fx.blur}px)`,
  transform:`scale(${fx.scale/100}) rotate(${fx.rotate}deg)`,
  transition:"filter 0.08s linear, transform 0.15s ease",
 }),[fx]);
 const fxDirty=fx.brightness!==100||fx.contrast!==100||fx.saturate!==100||fx.warmth!==0||fx.blur!==0||fx.scale!==100||fx.rotate!==0||fx.speed!==1;

 // Build readable segment list from split/cut markers inside the clip.
 const sortedCuts=useMemo(()=>[...cuts].filter(t=>t>0.05&&t<duration-0.05).sort((a,b)=>a-b),[cuts,duration]);
 const segments=useMemo(()=>{
  if(!duration)return[];
  const pts=[0,...sortedCuts,duration];
  return pts.slice(0,-1).map((from,idx)=>({index:idx,label:`Clip ${idx+1}`,from,to:pts[idx+1],len:pts[idx+1]-from}));
 },[sortedCuts,duration]);

 const activeCue=useMemo(()=>cues.find(c=>currentTime>=c.start&&currentTime<=c.end)||null,[cues,currentTime]);

 function begin(kind:Work){operation.current?.abort();const job={id:++generation.current,controller:new AbortController()};operation.current=job.controller;setWork(kind);setError("");return job;}
 function current(job:{id:number;controller:AbortController}){return mounted.current&&generation.current===job.id&&!job.controller.signal.aborted;}
 function finish(job:{id:number;controller:AbortController}){if(current(job)){setWork(null);operation.current=null;}}
 function cancel(){generation.current++;operation.current?.abort();operation.current=null;setWork(null);setMessage("Cancelled.");}
 function seek(time:number){seekRequest.current++;selection.current=false;if(video.current){const clamped=Math.max(0,Math.min(duration,time));video.current.currentTime=clamped;setCurrentTime(clamped);}}
 function togglePlay(){const el=video.current;if(!el||!media)return;if(el.paused)void el.play().catch(()=>setError("Click the video to start playback."));else el.pause();}
 function setInAtPlayhead(){if(!range||!media||blocked)return;const t=video.current?.currentTime??currentTime;const v=Math.max(0,Math.min(end-0.05,t));if(!validateRange(v,end,duration,media.frameRate)){changeRange(v,end);setMessage("Start trimmed to "+formatTime(v,2));}}
 function setOutAtPlayhead(){if(!range||!media||blocked)return;const t=video.current?.currentTime??currentTime;const v=Math.min(duration,Math.max(start+0.05,t));if(!validateRange(start,v,duration,media.frameRate)){changeRange(start,v);setMessage("End trimmed to "+formatTime(v,2));}}
 function splitAtPlayhead(){
  if(!media||blocked)return;
  const t=video.current?.currentTime??currentTime;
  if(t<=0.1||t>=duration-0.1){setMessage("Move the playhead inside the clip first.");return;}
  if(cuts.some(c=>Math.abs(c-t)<0.15)){setMessage("There's already a split right here.");return;}
  change({...historyRef.current.present,sceneMarkers:[...cuts,t].sort((a,b)=>a-b)},"Split clip");
  setMessage("Split at "+formatTime(t,2)+".");
 }
 function pickFile(selected:File|undefined){
  if(!selected||busy)return;
  const ext=selected.name.split(".").pop()?.toLowerCase();
  if(!ACCEPTED_TYPES.includes(selected.type)&&!["mp4","mov","webm","mkv"].includes(ext??"")){setError("Choose an MP4, MOV, WebM, or MKV video.");return;}
  if(!selected.size){setError("That file is empty.");return;}
  void openFile(selected);
 }
 async function openFile(selected:File,original=true){
  const job=begin("checking"),id=crypto.randomUUID();activeId.current=id;seekRequest.current++;selection.current=false;
  // eslint-disable-next-line react-hooks/purity
  setLoaded(null);setIdentity({id,createdAt:Date.now(),original});setFile(selected);setSourceUrl(URL.createObjectURL(selected));setMedia(null);setResult(null);setSaved(null);setCurrentTime(0);setIsPlaying(false);setIncludeCaptions(false);setFx(DEFAULT_FX);setTab("clips");send({type:"reset",value:empty()});setMessage("Loading video…");setHistoryMessage("");
  try{const info=await probeMedia(selected,job.controller.signal);if(!current(job))return;setMedia(info);send({type:"reset",value:{...empty(),ranges:[{id:crypto.randomUUID(),sourceId:id,start:0,end:info.duration}]}});setMessage("");}
  catch(error){if(current(job))setError(error instanceof Error?error.message:"Couldn't read that video.");}
  finally{finish(job);}
 }
 async function openProject(summary:SavedProjectSummary){
  const job=begin("opening");setMessage("Opening project…");
  try{
   await saveQueue.current.catch(()=>{});const project=await loadSavedProject(summary.id);job.controller.signal.throwIfAborted();const blob=project.sourceVideo??project.video;if(!blob)throw Error("Saved media is missing.");
   const info=await probeMedia(blob,job.controller.signal);if(!current(job))return;const original=Boolean(project.sourceVideo)&&!project.sourceIsExport,decisions=simpleDecisions(project,info.duration,original),invalid=validateSequence(decisions.ranges,project.id,info.duration,info.frameRate);if(invalid)throw Error(invalid);
   const source=new File([blob],project.fileName,{type:blob.type});activeId.current=project.id;seekRequest.current++;selection.current=false;setLoaded(project);setFile(source);setSourceUrl(URL.createObjectURL(source));setMedia(info);setIdentity({id:project.id,createdAt:project.createdAt,original});setSaved(null);setCurrentTime(0);setIsPlaying(false);setIncludeCaptions(Boolean(project.includeCaptions));send({type:"reset",value:decisions,revision:project.revision??0});
   const settings=project.exportSettings??{width:info.width,height:info.height,audio:info.hasAudio,timing:"source" as const,captions:"sidecar" as const,processor:"automatic" as const};
   setResult(project.video?{start:project.exportTrimStart??decisions.ranges[0].start,end:project.exportTrimEnd??decisions.ranges[0].end,blob:project.video,url:URL.createObjectURL(project.video),revision:project.exportRevision??0,id:project.exportId??project.id+"-legacy",duration:project.duration,vtt:project.exportCaptionsVtt??null,name:settings.fileName??outputFileName(project.fileName.replace(/\.[^.]+$/,""),DEFAULT_EXPORT_PREFERENCES),metadata:project.exportMetadata,settings}:null);
   setSaveStatus("Saved");setMessage("");
  }catch(error){if(current(job)){setError(error instanceof Error?error.message:"Couldn't open project.");setMessage("");}}
  finally{finish(job);}
 }
 async function newVideo(){try{await persist();}catch(error){setError(error instanceof Error?error.message:"Save failed.");return;}cancel();activeId.current=null;setFile(null);setSourceUrl(null);setMedia(null);setIdentity(null);setLoaded(null);setResult(null);setSaved(null);setFx(DEFAULT_FX);setIsPlaying(false);setMessage("");setError("");setHistoryMessage("");send({type:"reset",value:empty()});void refresh();}
 async function scan(job:{id:number;controller:AbortController},decisions:EditDecisions,replace=false){
  if(!file||!media||!identity)throw Error("Choose a video first.");
  const found=await analyzeScenes(file,identity.id,media.duration,0,media.duration,{mode:"quick",sensitivity:"balanced",scope:"source"},text=>{if(current(job))setMessage(text);},job.controller.signal);if(!current(job))throw new DOMException("Cancelled","AbortError");
  const merged=mergeSceneScan(decisions.sceneCuts??cutsFromLegacy(decisions.sceneMarkers),found.cuts,0,found.analysis.coverageEnd,replace,decisions.dismissedCuts);
  const next={...decisions,sceneMarkers:merged.map(cut=>cut.time),sceneCuts:merged,sceneAnalysis:found.analysis,scenesDetected:found.analysis.complete,includeSceneDetection:true};
  change(next,"Detect cuts");setMessage(found.cuts.length+" cuts found.");return next;
 }
 async function detect(){if(!file||!media||blocked)return;if(cuts.length&&!window.confirm("Rescan and replace existing splits?"))return;const job=begin("cuts");try{await scan(job,historyRef.current.present,true);}catch(error){if(current(job))setError(error instanceof Error?error.message:"Cut detection failed.");}finally{finish(job);}}
 async function recognize(job:{id:number;controller:AbortController},decisions:EditDecisions){
  if(!file||!media)throw Error("Choose a video first.");if(!media.hasAudio)throw Error("This video has no audio track.");
  const range=decisions.ranges[0],vtt=await transcribeLocally(file,range.start,range.end,text=>{if(current(job))setMessage(text);},job.controller.signal);if(!current(job))throw new DOMException("Cancelled","AbortError");
  const captions=parseCaptions(vtt).map(cue=>({...cue,start:cue.start+range.start,end:cue.end+range.start}));const next={...decisions,captions};change(next,"Generate captions");return next;
 }
 async function regenerate(){if(blocked||!file||!media)return;if(cues.length&&!window.confirm("Replace your current captions?"))return;const job=begin("captions");try{const next=await recognize(job,historyRef.current.present);setMessage(next.captions.length+" captions ready.");}catch(error){if(current(job))setError(error instanceof Error?error.message:"Transcription failed.");}finally{finish(job);}}
 async function processVideo(){
  if(!file||!media||!identity||blocked||!valid)return;
  if(media.hdr&&(start!==0||end!==media.duration)){setError("HDR trimming isn't supported yet. You can still download the original file.");return;}
  const job=begin("processing");let decisions=historyRef.current.present;
  try{
   if(includeCaptions&&!decisions.captions.length){try{decisions=await recognize(job,decisions);}catch(error){job.controller.signal.throwIfAborted();}}
   if(!current(job))return;const selected=decisions.ranges[0],revision=historyRef.current.revision,spec=outputSpec(media.width,media.height,media.hasAudio);
   const processed=await processLocally(file,selected.start,selected.end,(_phase,_status,text)=>{if(current(job))setMessage(text);},{sourceDuration:media.duration,sceneDetection:false,captions:false,ranges:[selected],outputSpec:spec,signal:job.controller.signal});
   if(!current(job))return;setMessage("Checking export…");const measured=await validateOutput(processed.video,{...media,width:spec.width,height:spec.height,hasAudio:spec.audio},selected.end-selected.start,job.controller.signal);if(!current(job))return;
   const delivered=mapCuesToOutput(decisions.captions,[selected]).filter(cue=>cue.text.trim()&&isSubtitleInterval(cue.start,cue.end)),name=outputFileName(file.name.replace(/\.[^.]+$/,""),loaded?.exportPreferences??DEFAULT_EXPORT_PREFERENCES);
   setResult({start:selected.start,end:selected.end,blob:processed.video,url:URL.createObjectURL(processed.video),revision,id:crypto.randomUUID(),duration:measured.duration,vtt:delivered.length?serializeCaptions(delivered):null,name,metadata:measured,settings:{width:measured.width,height:measured.height,audio:measured.hasAudio,timing:"source",captions:"sidecar",processor:"automatic",fileName:name}});
   setMessage("Export ready — click Download MP4.");
  }catch(error){if(current(job))setError(error instanceof Error?error.message:"Export failed.");}
  finally{finish(job);}
 }
 async function backup(){
  if(!file||!media||!loaded)return;const job=begin("backup");
  try{const manifest=await createBackup(loaded,historyRef.current.present,media,file,job.controller.signal,progress=>{if(current(job))setMessage("Preparing backup… "+Math.round(progress*100)+"%");});if(!current(job))return;const blob=backupBlob(manifest,file,loaded.mediaAssets),url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download=projectFileStem(loaded.title??loaded.fileName)+".cutmark";a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);setMessage("Backup download started.");}
  catch(error){if(current(job))setError(error instanceof Error?error.message:"Backup failed.");}finally{finish(job);}
 }
 function changeRange(start:number,end:number){if(!range||blocked)return;change({...historyRef.current.present,ranges:[{...range,start,end}]},"Change trim");}
 function patchCue(id:number,patch:Partial<CaptionCue>,typing=false){change({...historyRef.current.present,captions:historyRef.current.present.captions.map(cue=>cue.id===id?{...cue,...patch}:cue)},typing?"Edit caption text":"Adjust caption",typing?"caption-"+id:undefined);}
 function addCue(){const playhead=video.current?.currentTime??0,s=Math.max(0,Math.min(duration-.001,playhead)),id=Math.max(0,...cues.map(cue=>cue.id))+1;change({...historyRef.current.present,captions:[...cues,{id,start:s,end:Math.min(duration,s+2),text:"New caption"}]},"Add caption");}
 function removeCut(time:number){change({...historyRef.current.present,sceneMarkers:cuts.filter(c=>c!==time)},"Remove split");}
 async function inspectEnd(){if(!file)return;const ticket=++seekRequest.current,sourceGeneration=generation.current;const point=await lastIncludedFrame(file,end).catch(()=>null);if(ticket===seekRequest.current&&sourceGeneration===generation.current)seek(Math.max(start,point??end-1/(media?.frameRate??30)));}
 const displayedSave=blocked?"Kept unchanged":saveStatus||"Saved";

 return (
  <section
   className="cm-shell"
   aria-label="Video editor"
   tabIndex={0}
   onKeyDown={event=>{
    if(event.target instanceof HTMLElement&&event.target.closest("input,textarea,select,video,button,a,summary"))return;
    if(busy||blocked)return;
    const key=event.key.toLowerCase();
    if((event.ctrlKey||event.metaKey)&&key==="z"){event.preventDefault();send({type:event.shiftKey?"redo":"undo"});return;}
    if(!media)return;
    if(event.code==="Space"){event.preventDefault();togglePlay();}
    else if(key==="k"){event.preventDefault();video.current?.pause();}
    else if(key==="j"){event.preventDefault();seek((video.current?.currentTime??currentTime)-5);}
    else if(key==="l"){event.preventDefault();seek((video.current?.currentTime??currentTime)+5);}
    else if(key==="i"){event.preventDefault();setInAtPlayhead();}
    else if(key==="o"){event.preventDefault();setOutAtPlayhead();}
    else if(key==="c"){event.preventDefault();splitAtPlayhead();}
   }}
  >
   {/* Simple Top Header */}
   <header className="cm-header">
    <div className="cm-header-left">
     <strong>{file?loaded?.title??file.name:"New project"}</strong>
     {file&&<span className="cm-subtle">{displayedSave}</span>}
    </div>
    <div className="cm-timecode">{formatTime(currentTime,2)} <span className="cm-subtle">/ {formatTime(duration,2)}</span></div>
    <div className="cm-header-right">
     {file?<button type="button" className="cm-btn" disabled={busy} onClick={()=>void newVideo()}>New</button>:<button type="button" className="cm-btn" disabled={busy} onClick={()=>fileInput.current?.click()}>Import video</button>}
     <button type="button" className="cm-btn-primary" disabled={busy||blocked||!valid} onClick={()=>void processVideo()}>{work==="processing"?"Exporting…":"Export MP4"}</button>
    </div>
   </header>

   {/* Main 2-Column Body: Labeled Inspector + Preview Stage */}
   <div className="cm-body">
    <aside className="cm-panel">
     <div className="cm-tabs" role="tablist">
      <button type="button" role="tab" aria-selected={tab==="clips"} className={tab==="clips"?"cm-tab active":"cm-tab"} onClick={()=>setTab("clips")}>Clips</button>
      <button type="button" role="tab" aria-selected={tab==="effects"} className={tab==="effects"?"cm-tab active":"cm-tab"} onClick={()=>setTab("effects")}>Effects</button>
      <button type="button" role="tab" aria-selected={tab==="captions"} className={tab==="captions"?"cm-tab active":"cm-tab"} onClick={()=>{setTab("captions");if(file)setIncludeCaptions(true);}}>Captions</button>
     </div>

     <div className="cm-panel-body">
      {tab==="clips"&&(
       <>
        {!file?(
         <>
          <p className="cm-section-title">Recent projects</p>
          {historyState==="loading"?<p className="cm-note">Loading…</p>:!projects.length?<p className="cm-note">Nothing saved yet. Drop a video on the right to start editing.</p>:(
           <div className="cm-list">
            {projects.map(project=>(
             <div key={project.id} className="cm-row">
              <button type="button" className="cm-row-main" disabled={busy} onClick={()=>void openProject(project)}>
               <span>{project.title??project.fileName}</span>
               <small>{projectEditedAt(project)?new Date(projectEditedAt(project)).toLocaleDateString():"Draft"}</small>
              </button>
              <button type="button" className="cm-icon-x" aria-label={"Delete "+(project.title??project.fileName)} onClick={async()=>{if(!window.confirm("Delete this project from this browser?"))return;try{await deleteSavedProject(project.id);await refresh();}catch(err){setHistoryMessage(err instanceof Error?err.message:"Delete failed.");setHistoryState("failed");}}}>×</button>
             </div>
            ))}
           </div>
          )}
         </>
        ):(
         <>
          <div className="cm-row-head">
           <span className="cm-section-title">Segments ({segments.length})</span>
           <button type="button" className="cm-btn-sm" disabled={busy||blocked||!media} onClick={()=>void detect()}>Auto-find cuts</button>
          </div>
          <div className="cm-list">
           {segments.map(seg=>(
            <div key={seg.index} className="cm-row">
             <button type="button" className="cm-row-main" onClick={()=>seek(seg.from)}>
              <span>{seg.label}</span>
              <small>{formatTime(seg.from,1)} – {formatTime(seg.to,1)} ({seg.len.toFixed(1)}s)</small>
             </button>
             <button type="button" className="cm-btn-sm" title="Trim export to just this clip" onClick={()=>{changeRange(seg.from,seg.to);seek(seg.from);}}>Keep</button>
            </div>
           ))}
          </div>
          {sortedCuts.length>0&&(
           <>
            <p className="cm-section-title" style={{marginTop:10}}>Split points</p>
            <div className="cm-list">
             {sortedCuts.map((t,i)=>(
              <div key={i} className="cm-row compact">
               <button type="button" className="cm-row-main" onClick={()=>seek(t)}><small>{formatTime(t,2)}</small></button>
               <button type="button" className="cm-icon-x" aria-label="Remove split" onClick={()=>removeCut(t)}>×</button>
              </div>
             ))}
            </div>
           </>
          )}
          <div className="cm-panel-foot">
           <label className="cm-check"><input type="checkbox" checked={snap} onChange={e=>setSnap(e.target.checked)}/><span>Snap trim edges to splits</span></label>
           <a className="cm-link" href={sourceUrl??undefined} download={file.name}>Download original file</a>
           {blocked&&<button type="button" className="cm-btn-sm" onClick={()=>void backup()}>Download backup</button>}
          </div>
         </>
        )}
       </>
      )}

      {tab==="effects"&&(
       <>
        <div className="cm-row-head">
         <span className="cm-section-title">Looks</span>
         {fxDirty&&<button type="button" className="cm-btn-sm" onClick={()=>setFx(DEFAULT_FX)}>Reset</button>}
        </div>
        <div className="cm-presets">
         {FX_PRESETS.map(p=>(
          <button key={p.name} type="button" className="cm-btn-sm" onClick={()=>setFx(v=>({...v,...p.fx}))}>{p.name}</button>
         ))}
        </div>
        <div className="cm-sliders">
         <label><span>Brightness <b>{fx.brightness}%</b></span><input type="range" min={50} max={150} value={fx.brightness} onChange={e=>setFx(v=>({...v,brightness:+e.target.value}))}/></label>
         <label><span>Contrast <b>{fx.contrast}%</b></span><input type="range" min={50} max={150} value={fx.contrast} onChange={e=>setFx(v=>({...v,contrast:+e.target.value}))}/></label>
         <label><span>Saturation <b>{fx.saturate}%</b></span><input type="range" min={0} max={200} value={fx.saturate} onChange={e=>setFx(v=>({...v,saturate:+e.target.value}))}/></label>
         <label><span>Warmth <b>{fx.warmth}%</b></span><input type="range" min={0} max={60} value={fx.warmth} onChange={e=>setFx(v=>({...v,warmth:+e.target.value}))}/></label>
         <label><span>Blur <b>{fx.blur}px</b></span><input type="range" min={0} max={8} step={0.5} value={fx.blur} onChange={e=>setFx(v=>({...v,blur:+e.target.value}))}/></label>
         <label><span>Zoom <b>{fx.scale}%</b></span><input type="range" min={100} max={150} value={fx.scale} onChange={e=>setFx(v=>({...v,scale:+e.target.value}))}/></label>
        </div>
        <div className="cm-row-head" style={{marginTop:4}}>
         <span className="cm-section-title">Rotate</span>
         <button type="button" className="cm-btn-sm" onClick={()=>setFx(v=>({...v,rotate:(v.rotate+90)%360}))}>{fx.rotate}°</button>
        </div>
        <div className="cm-row-head">
         <span className="cm-section-title">Speed</span>
         <div className="cm-speed-row">
          {[0.5,1,1.25,1.5,2].map(s=>(
           <button key={s} type="button" className={fx.speed===s?"cm-btn-sm active":"cm-btn-sm"} onClick={()=>setFx(v=>({...v,speed:s}))}>{s}×</button>
          ))}
         </div>
        </div>
        <p className="cm-note" style={{marginTop:"auto"}}>Effects preview live in the player while you edit.</p>
       </>
      )}

      {tab==="captions"&&(
       <>
        <div className="cm-row-head">
         <span className="cm-section-title">Captions ({cues.length})</span>
         <button type="button" className="cm-btn-sm" disabled={busy||!media} onClick={addCue}>+ Add</button>
        </div>
        <button type="button" className="cm-btn-full" disabled={busy||!media?.hasAudio} onClick={()=>void regenerate()}>Auto-generate captions</button>
        <div className="cm-list">
         {!file?<p className="cm-note">Load a video first to add or transcribe captions.</p>:
         !cues.length?<p className="cm-note">No captions yet. Click Auto-generate or + Add.</p>:
         cues.map(cue=>(
          <div key={cue.id} className="cm-cue">
           <div className="cm-row-head">
            <button type="button" className="cm-link-time" onClick={()=>seek(cue.start)}>{formatTime(cue.start,2)}</button>
            <button type="button" className="cm-icon-x" aria-label="Remove caption" onClick={()=>change({...historyRef.current.present,captions:cues.filter(i=>i.id!==cue.id)},"Remove caption")}>×</button>
           </div>
           <textarea value={cue.text} rows={2} disabled={busy} onChange={e=>patchCue(cue.id,{text:e.target.value},true)}/>
           <div className="cm-cue-times">
            <label>In<TimeField value={cue.start} label={"Caption "+cue.id+" start"} disabled={busy} validate={v=>validateRange(v,cue.end,duration)??(isSubtitleInterval(v,cue.end)?null:"Keep 1ms gap")} onCommit={v=>patchCue(cue.id,{start:v})}/></label>
            <label>Out<TimeField value={cue.end} label={"Caption "+cue.id+" end"} disabled={busy} validate={v=>validateRange(cue.start,v,duration)??(isSubtitleInterval(cue.start,v)?null:"Keep 1ms gap")} onCommit={v=>patchCue(cue.id,{end:v})}/></label>
           </div>
          </div>
         ))}
        </div>
        {file&&!blocked&&outputCues.length>0&&(
         <a className="cm-btn-full" href={"data:application/x-subrip;charset=utf-8,"+encodeURIComponent(serializeSubRip(outputCues))} download={projectFileStem(file.name.replace(/\.[^.]+$/,""))+"-captions.srt"}>Download .srt subtitles</a>
        )}
       </>
      )}
     </div>
    </aside>

    {/* Preview Stage + Single Clear Toolbar */}
    <div className="cm-stage">
     <div
      className={"cm-canvas"+(dragging?" is-dragging":"")}
      onDragOver={event=>{if(!file){event.preventDefault();setDragging(true);}}}
      onDragLeave={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node))setDragging(false);}}
      onDrop={event=>{if(!file){event.preventDefault();setDragging(false);pickFile(event.dataTransfer.files[0]);}}}
     >
      {!file?(
       <div className="cm-empty">
        <p className="cm-empty-title">Drop a video here</p>
        <p className="cm-empty-sub">Trim, split, apply color &amp; effects, and add captions right in your browser.</p>
        <button type="button" className="cm-btn-primary" onClick={()=>fileInput.current?.click()}>Choose video</button>
       </div>
      ):(
       <>
        <video
         key={sourceUrl}
         ref={video}
         src={sourceUrl??undefined}
         playsInline
         preload="metadata"
         className="cm-video"
         style={fxStyle}
         onClick={togglePlay}
         onPlay={()=>setIsPlaying(true)}
         onPause={()=>{setIsPlaying(false);selection.current=false;}}
         onTimeUpdate={event=>{const el=event.currentTarget;setCurrentTime(el.currentTime);if(selection.current&&el.currentTime>=end){el.pause();selection.current=false;}}}
         onError={()=>setError("This browser can't preview that codec. You can still download the original file.")}
        >
         {sourceCaptions&&<track key={sourceCaptions} src={sourceCaptions} kind="captions" srcLang="und" label="Captions" default/>}
        </video>
        {activeCue&&<div className="cm-caption-overlay">{activeCue.text}</div>}
       </>
      )}
      <input ref={fileInput} type="file" tabIndex={-1} className="sr-only" disabled={busy} accept={ACCEPTED_TYPES.join(",")+",.mp4,.mov,.webm,.mkv"} onChange={e=>{pickFile(e.target.files?.[0]);e.currentTarget.value="";}}/>
     </div>

     {/* Single Intuitive Toolbar */}
     <div className="cm-toolbar">
      <div className="cm-tool-group">
       <button type="button" className="cm-btn-sm" disabled={busy||!media} onClick={()=>seek(0)}>Start</button>
       <button type="button" className="cm-btn" disabled={busy||!media} onClick={togglePlay}>{isPlaying?"Pause":"Play"}</button>
       <button type="button" className="cm-btn-sm" disabled={busy||!media} onClick={()=>void inspectEnd()}>End</button>
      </div>
      <div className="cm-tool-group">
       <button type="button" className="cm-btn-sm" disabled={busy||!media||blocked} onClick={splitAtPlayhead} title="Keyboard: C">Split</button>
       <button type="button" className="cm-btn-sm" disabled={busy||!media||blocked} onClick={setInAtPlayhead} title="Keyboard: I">Trim Start</button>
       <button type="button" className="cm-btn-sm" disabled={busy||!media||blocked} onClick={setOutAtPlayhead} title="Keyboard: O">Trim End</button>
      </div>
      <div className="cm-tool-group">
       <button type="button" className="cm-btn-sm" disabled={busy||!history.past.length||blocked} onClick={()=>send({type:"undo"})}>Undo</button>
       <button type="button" className="cm-btn-sm" disabled={busy||!history.future.length||blocked} onClick={()=>send({type:"redo"})}>Redo</button>
       {result&&<a className="cm-btn-primary" href={result.url} download={result.name}>Download MP4</a>}
       {busy&&<button type="button" className="cm-btn-sm" onClick={cancel}>Cancel</button>}
      </div>
     </div>

     {(message||error||historyMessage)&&<p className={"cm-msg"+(error?" is-error":"")} role={error?"alert":"status"}>{error||message||historyMessage}</p>}
    </div>
   </div>

   {/* Timeline */}
   <SimpleTimeline key={identity?.id??"empty"} duration={duration||60} start={file?start:0} end={file?end:0} currentTime={currentTime} videoRef={video} frameRate={media?.frameRate??null} cuts={cuts} snap={snap} disabled={busy||blocked||!media} cues={cues} onChange={changeRange} onSeek={seek}/>
  </section>
 );
}
