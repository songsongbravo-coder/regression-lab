// Run synchronously before the body is parsed to avoid a wrong-theme first paint.
(()=>{
 const media=matchMedia('(prefers-color-scheme: dark)');
 let preference='system';
 try{const saved=localStorage.getItem('rl-appearance');if(['light','dark','system'].includes(saved))preference=saved;}catch{}
 function apply(){document.documentElement.dataset.theme=preference==='system'?(media.matches?'dark':'light'):preference;}
 apply();media.addEventListener('change',apply);
 document.addEventListener('DOMContentLoaded',()=>{
  const controls=document.querySelectorAll('[name=appearance]');
  controls.forEach(input=>{input.checked=input.value===preference;input.addEventListener('change',()=>{preference=input.value;try{localStorage.setItem('rl-appearance',preference);}catch{}apply();});});
 });
})();
