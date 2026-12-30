(function(){
 const panel=document.getElementById('admin-access-message');
 const status=document.getElementById('admin-access-status');
 const workspace=document.getElementById('admin-content');
 if(!panel||!status||!workspace)return;
 fetch('/api/admin/access',{credentials:'same-origin',cache:'no-store'})
  .then(async response=>{
   const data=await response.json().catch(()=>({}));
   if(!response.ok)throw new Error(data.error||'Administrator access denied.');
   workspace.hidden=false;
   panel.hidden=true;
  })
  .catch(error=>{
   status.textContent=error.message||'Administrator access could not be verified.';
   const heading=panel.querySelector('h1');
   if(heading)heading.innerHTML='Access <span>restricted.</span>';
  });
})();
