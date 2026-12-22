/** Bounded page-side admission, not authority. An active native call cannot be
 * cancelled by JS; retain its slot until settlement even when its HTTP caller aborts. */
class NativeSigningQueue {
 private active=false;
 private waiting:Array<{start():void}>=[];
 run<T>(signal:AbortSignal,work:()=>Promise<T>):Promise<T>{
  if(signal.aborted)return Promise.reject(signal.reason);
  if(this.active&&this.waiting.length>=32)return Promise.reject(Error('Native signing is busy. No request was sent.'));
  return new Promise<T>((resolve,reject)=>{
   const deadline=performance.now()+5000;
   const cleanup=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);};
   const fail=(reason:unknown)=>{const i=this.waiting.indexOf(job);if(i<0)return;this.waiting.splice(i,1);cleanup();reject(reason);};
   const abort=()=>fail(signal.reason);
   const job={start:()=>{
    cleanup();
    if(performance.now()>=deadline){reject(Error('Native signing wait expired. No request was sent.'));return;}
    this.active=true;
    void Promise.resolve().then(()=>{signal.throwIfAborted();return work();}).then(resolve,reject).finally(()=>{
     this.active=false;while(!this.active&&this.waiting.length)this.waiting.shift()!.start();
    });
   }};
   const timer=this.active?setTimeout(()=>fail(Error('Native signing wait expired. No request was sent.')),5000):undefined;
   if(!this.active){job.start();return;}
   this.waiting.push(job);signal.addEventListener('abort',abort,{once:true});
  });
 }
}
export const nativeSigningQueue=new NativeSigningQueue();
