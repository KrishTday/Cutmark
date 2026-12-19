"use client";
import {memo,useEffect,useMemo,useRef,useState,type PointerEvent as ReactPointerEvent,type RefObject} from "react";
import TimeField from "./TimeField";
import {formatTime,minimumSelection,validateRange} from "@/lib/timing";
import type {CaptionCue} from "@/lib/captions";

interface Props {
 duration:number;start:number;end:number;currentTime:number;frameRate:number|null;cuts:number[];
 snap:boolean;disabled:boolean;videoRef?:RefObject<HTMLVideoElement|null>;
 cues?:CaptionCue[];
 onChange:(start:number,end:number)=>void;onSeek:(time:number)=>void;
}
type Range={start:number;end:number};
type Gesture={
 kind:"start"|"end"|"scrub";pointerId:number;element:HTMLElement;
 x:number;left:number;width:number;start:number;end:number;originalTime:number;
 pendingX:number;shift:boolean;target?:number;video:HTMLVideoElement|null;playing:boolean;
};

const CutMarkers=memo(function CutMarkers({cuts,duration}:{cuts:number[];duration:number}){
 return cuts.filter(time=>time>=0&&time<=duration).map((time,index)=><span key={index} className="nle-cut-line" style={{left:(duration?time/duration*100:0)+"%"}} title={"Scene change at "+formatTime(time)}/>);
});

// Subtle deterministic waveform bar heights so the A1 track stays calm and fast.
const WAVE_BARS = Array.from({length:120},(_,i)=>{
 const a=Math.abs(Math.sin(i*0.41))*0.55;
 const b=Math.abs(Math.cos(i*0.17))*0.35;
 return Math.max(0.12,Math.min(0.95,a+b));
});

export default function SimpleTimeline({duration,start,end,currentTime,frameRate,cuts,snap,disabled,videoRef,cues=[],onChange,onSeek}:Props){
 const track=useRef<HTMLDivElement>(null),playhead=useRef<HTMLSpanElement>(null);
 const handles=useRef<{start:HTMLButtonElement|null;end:HTMLButtonElement|null}>({start:null,end:null});
 const gesture=useRef<Gesture|null>(null),animation=useRef<number|null>(null);
 const seekRef=useRef(onSeek);
 const [draft,setDraft]=useState<Range|null>(null),[scrubbing,setScrubbing]=useState(false);
 const shown=draft??{start,end},minimum=minimumSelection(duration,frameRate);
 const percent=(time:number)=>duration?Math.max(0,Math.min(100,time/duration*100)):0;
 useEffect(()=>{seekRef.current=onSeek;},[onSeek]);

 const scenes=useMemo(()=>{
  if(!duration)return[];
  const pts=[0,...[...cuts].filter(t=>t>0.1&&t<duration-0.1).sort((a,b)=>a-b),duration];
  return pts.slice(0,-1).map((from,i)=>({label:`SCENE_${String(i+1).padStart(2,"0")}`,from,to:pts[i+1]}));
 },[cuts,duration]);

 function stopFrame(){if(animation.current!==null)cancelAnimationFrame(animation.current);animation.current=null;}
 function release(drag:Gesture){if(drag.element.hasPointerCapture(drag.pointerId))drag.element.releasePointerCapture(drag.pointerId);}
 function cancel(){
  const drag=gesture.current;if(!drag)return;
  gesture.current=null;stopFrame();setDraft(null);setScrubbing(false);release(drag);
  if(drag.kind==="scrub"){seekRef.current(drag.originalTime);if(drag.playing)void drag.video?.play().catch(()=>{});}
 }
 useEffect(()=>{
  const abandon=()=>{
   const drag=gesture.current;if(!drag)return;
   gesture.current=null;
   if(animation.current!==null)cancelAnimationFrame(animation.current);animation.current=null;
   setDraft(null);setScrubbing(false);
   if(drag.element.hasPointerCapture(drag.pointerId))drag.element.releasePointerCapture(drag.pointerId);
   if(drag.kind==="scrub"){seekRef.current(drag.originalTime);if(drag.playing)void drag.video?.play().catch(()=>{});}
  };
  window.addEventListener("blur",abandon);window.addEventListener("resize",abandon);
  return()=>{window.removeEventListener("blur",abandon);window.removeEventListener("resize",abandon);if(animation.current!==null)cancelAnimationFrame(animation.current);gesture.current=null;};
 },[]);
 useEffect(()=>{
  const element=videoRef?.current;let frame:number|null=null;
  const draw=()=>{if(gesture.current?.kind!=="scrub"&&playhead.current)playhead.current.style.left=percent(element?.currentTime??currentTime)+"%";};
  const tick=()=>{draw();frame=element&&!element.paused&&!element.ended?requestAnimationFrame(tick):null;};
  const update=()=>{draw();if(element&&!element.paused&&frame===null)frame=requestAnimationFrame(tick);};
  const events=["play","pause","ended","seeking","seeked","timeupdate"];
  events.forEach(name=>element?.addEventListener(name,update));update();
  return()=>{if(frame!==null)cancelAnimationFrame(frame);events.forEach(name=>element?.removeEventListener(name,update));};
  // eslint-disable-next-line react-hooks/exhaustive-deps
 },[videoRef,duration,currentTime]);

 function valueAt(drag:Gesture){
  if(drag.kind!=="scrub"&&drag.pendingX===drag.x)return drag[drag.kind];
  const raw=drag.kind==="scrub"?(drag.pendingX-drag.left)/drag.width*duration:
   drag[drag.kind]+(drag.pendingX-drag.x)/drag.width*duration;
  const low=drag.kind==="end"?drag.start+minimum:0,high=drag.kind==="start"?drag.end-minimum:duration;
  let value=Math.max(low,Math.min(high,raw));
  if(drag.kind!=="scrub"&&snap&&!drag.shift){
   const pixel=duration/drag.width;
   if(drag.target!==undefined&&Math.abs(value-drag.target)<=12*pixel)return drag.target;
   drag.target=undefined;
   for(const cut of cuts){if(cut<low||cut>high||!Number.isFinite(cut))continue;if(Math.abs(cut-value)<=8*pixel&&(drag.target===undefined||Math.abs(cut-value)<Math.abs(drag.target-value)))drag.target=cut;}
   if(drag.target!==undefined)value=drag.target;
  }else drag.target=undefined;
  return value;
 }
 function drawGesture(drag:Gesture){
  const value=valueAt(drag);
  if(drag.kind==="scrub"){
   if(playhead.current)playhead.current.style.left=percent(value)+"%";
   seekRef.current(value);
   return null;
  }
  const next=drag.kind==="start"?{start:value,end:drag.end}:{start:drag.start,end:value};
  setDraft(next);return next;
 }
 function begin(event:ReactPointerEvent<HTMLElement>,kind:Gesture["kind"]){
  if(disabled||gesture.current||!event.isPrimary||event.button!==0||!duration)return;
  const box=track.current?.getBoundingClientRect();if(!box||box.width<=2)return;
  event.preventDefault();event.stopPropagation();
  const style=getComputedStyle(track.current!),scale=box.width/parseFloat(style.width);
  const leftBorder=parseFloat(style.borderLeftWidth)*scale,rightBorder=parseFloat(style.borderRightWidth)*scale;
  const left=box.left+leftBorder,width=box.width-leftBorder-rightBorder;
  if(kind!=="scrub"&&(end-start)/duration*width<44){
   const from=left+start/duration*width,to=left+end/duration*width;
   if(Math.abs(event.clientX-from)!==Math.abs(event.clientX-to))kind=Math.abs(event.clientX-from)<Math.abs(event.clientX-to)?"start":"end";
  }
  const element=kind==="scrub"?track.current!:handles.current[kind]!;
  const drag:Gesture={kind,pointerId:event.pointerId,element,x:event.clientX,left,width,start,end,originalTime:videoRef?.current?.currentTime??currentTime,pendingX:event.clientX,shift:event.shiftKey,video:videoRef?.current??null,playing:Boolean(videoRef?.current&&!videoRef.current.paused)};
  gesture.current=drag;element.focus({preventScroll:true});element.setPointerCapture(event.pointerId);
  if(kind==="scrub"){drag.video?.pause();setScrubbing(true);drawGesture(drag);}else setDraft({start,end});
 }
 function move(event:ReactPointerEvent<HTMLElement>){
  const drag=gesture.current;if(!drag||event.pointerId!==drag.pointerId)return;
  drag.pendingX=event.clientX;drag.shift=event.shiftKey;
  if(animation.current===null)animation.current=requestAnimationFrame(()=>{animation.current=null;if(gesture.current===drag)drawGesture(drag);});
 }
 function finish(event:ReactPointerEvent<HTMLElement>){
  const drag=gesture.current;if(!drag||event.pointerId!==drag.pointerId)return;
  event.stopPropagation();stopFrame();drag.pendingX=event.clientX;drag.shift=event.shiftKey;
  const next=drawGesture(drag);gesture.current=null;release(drag);setDraft(null);setScrubbing(false);
  if(drag.kind==="scrub"&&drag.playing)void drag.video?.play().catch(()=>{});
  if(next&&!validateRange(next.start,next.end,duration,frameRate)&&(next.start!==start||next.end!==end))onChange(next.start,next.end);
 }

 return (
  <section aria-label="Clip trim controls" className="nle-timeline-panel timeline-editor" onKeyDownCapture={event=>{if(event.key==="Escape"&&gesture.current){event.preventDefault();event.stopPropagation();cancel();}}}>
   <div className="nle-timeline-head">
    <div className="nle-timeline-title">
     <span>Timeline</span>
     <span className="nle-muted">{formatTime(shown.end-shown.start)} selected</span>
    </div>
    <div className="nle-time-fields">
     <label>In<TimeField value={shown.start} label="Clip in time" disabled={disabled||draft!==null||scrubbing} validate={value=>validateRange(value,end,duration,frameRate)} onCommit={value=>onChange(value,end)}/></label>
     <label>Out<TimeField value={shown.end} label="Clip out time" disabled={disabled||draft!==null||scrubbing} validate={value=>validateRange(start,value,duration,frameRate)} onCommit={value=>onChange(start,value)}/></label>
    </div>
   </div>

   <div className="nle-tracks-shell">
    {/* Track Labels Column */}
    <div className="nle-track-labels" aria-hidden="true">
     <div className="nle-ruler-spacer" />
     <div className="nle-track-label">V1</div>
     <div className="nle-track-label">A1</div>
     <div className="nle-track-label">T1</div>
    </div>

    {/* Track Lanes Column */}
    <div className="nle-track-lanes">
     <div className="timeline-ruler nle-ruler" aria-hidden="true">
      {[0,.25,.5,.75,1].map((part,index)=><span key={part} style={{left:part*100+"%",transform:index===0?"none":index===4?"translateX(-100%)":"translateX(-50%)"}}>{formatTime(part*duration,2)}</span>)}
     </div>

     <div ref={track} role="group" aria-label="Video timeline" aria-disabled={disabled} tabIndex={disabled?-1:0} className="nle-lanes-interactive" data-dragging={draft?"trim":scrubbing?"scrub":undefined}
      onPointerDown={event=>begin(event,"scrub")} onPointerMove={move} onPointerUp={finish}
      onPointerCancel={event=>{if(gesture.current?.pointerId===event.pointerId)cancel();}} onLostPointerCapture={event=>{if(gesture.current?.pointerId===event.pointerId)cancel();}}
      onKeyDown={event=>{if(event.target!==event.currentTarget||disabled||gesture.current)return;const step=event.shiftKey?1:frameRate?1/frameRate:.01;let time=videoRef?.current?.currentTime??currentTime;if(event.key==="ArrowLeft")time-=step;else if(event.key==="ArrowRight")time+=step;else if(event.key==="Home")time=0;else if(event.key==="End")time=duration;else return;event.preventDefault();onSeek(Math.max(0,Math.min(duration,time)));}}>

      {/* V1 Video & Scenes Track */}
      <div className="nle-lane nle-lane-v1">
       {scenes.map((scene,i)=>{
        const left=percent(scene.from),width=Math.max(0,percent(scene.to)-left);
        return <div key={i} className="nle-scene-block" style={{left:left+"%",width:width+"%"}}><span>{scene.label}</span></div>;
       })}
       <div className="nle-selection-overlay" style={{left:percent(shown.start)+"%",width:Math.max(0,percent(shown.end)-percent(shown.start))+"%"}}/>
       <CutMarkers cuts={cuts} duration={duration}/>
       {(["start","end"] as const).map(handle=><button key={handle} ref={element=>{handles.current[handle]=element;}} type="button" role="slider" aria-label={handle==="start"?"Clip in point":"Clip out point"} aria-orientation="horizontal" aria-valuemin={handle==="start"?0:shown.start+minimum} aria-valuemax={handle==="start"?shown.end-minimum:duration} aria-valuenow={shown[handle]} aria-valuetext={formatTime(shown[handle])} disabled={disabled} className="nle-trim-handle" style={{left:percent(shown[handle])+"%"}}
        onPointerDown={event=>begin(event,handle)}
        onKeyDown={event=>{if(gesture.current)return;let value=handle==="start"?start:end;const step=event.shiftKey?1:frameRate?1/frameRate:.01;if(event.key==="ArrowLeft"||event.key==="ArrowDown")value-=step;else if(event.key==="ArrowRight"||event.key==="ArrowUp")value+=step;else if(event.key==="Home")value=handle==="start"?0:start+minimum;else if(event.key==="End")value=handle==="end"?duration:end-minimum;else return;event.preventDefault();const next=handle==="start"?{start:Math.max(0,Math.min(end-minimum,value)),end}:{start,end:Math.min(duration,Math.max(start+minimum,value))};if(!validateRange(next.start,next.end,duration,frameRate))onChange(next.start,next.end);}}>
        <span aria-hidden="true"/><span aria-hidden="true"/>
       </button>)}
      </div>

      {/* A1 Audio Waveform Track */}
      <div className="nle-lane nle-lane-a1" aria-hidden="true">
       <div className="nle-wave-strip">
        {WAVE_BARS.map((h,i)=><span key={i} style={{height:Math.round(h*100)+"%"}}/>)}
       </div>
      </div>

      {/* T1 Captions Track */}
      <div className="nle-lane nle-lane-t1" aria-hidden="true">
       {cues.map(cue=>{
        const left=percent(cue.start),width=Math.max(0.8,percent(cue.end)-left);
        return <span key={cue.id} className="nle-caption-block" style={{left:left+"%",width:width+"%"}} title={cue.text}/>;
       })}
      </div>

      {/* Full-Height Playhead */}
      <span ref={playhead} className="nle-playhead" style={{left:0}} aria-hidden="true">
       <i />
      </span>
     </div>
    </div>
   </div>
  </section>
 );
}
