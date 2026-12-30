(function(){
 const panel=document.getElementById('admin-access-message');
 const status=document.getElementById('admin-access-status');
 const workspace=document.getElementById('admin-content');
 if(!panel||!status||!workspace)return;

 const list=document.getElementById('artist-account-list');
 const loadStatus=document.getElementById('artist-load-status');
 const refresh=document.getElementById('refresh-artists');

 function renderArtists(artists){
  list.replaceChildren();
  if(!artists.length){
   loadStatus.textContent='No artist accounts have been created yet.';
   return;
  }
  loadStatus.textContent=artists.length+' artist account'+(artists.length===1?'':'s')+' found (maximum 100 shown).';
  artists.forEach(artist=>{
   const item=document.createElement('article');
   item.className='release-item';
   const details=document.createElement('div');
   const name=document.createElement('strong');
   name.textContent=artist.artist_name||'Artist name not set';
   const email=document.createElement('p');
   email.textContent=artist.email||'Email unavailable';
   const state=document.createElement('small');
   state.textContent='Account: '+(artist.account_status||'unknown')+' · Email: '+(artist.email_verified_at?'verified':'not verified');
   details.append(name,email,state);
   if(artist.email==='verification-test-c45f9b52-0db6-44f5-9395-a62d7031bb1c@example.invalid'){
    const remove=document.createElement('button');
    remove.type='button';
    remove.textContent='Remove test account';
    remove.addEventListener('click',async()=>{
     if(!window.confirm('Delete this temporary verification test account? This cannot be undone.'))return;
     remove.disabled=true;
     try{
      const response=await fetch('/api/admin/delete-verification-test',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'}});
      const data=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error([data.error,data.diagnostic].filter(Boolean).join(' — ')||'Could not remove test account.');
      await loadArtists();
     }catch(error){
      window.alert(error.message||'Could not remove test account.');
      remove.disabled=false;
     }
    });
    details.append(remove);
   }
   item.append(details);
   list.append(item);
  });
 }

 async function loadArtists(){
  loadStatus.textContent='Loading artist accounts…';
  refresh.disabled=true;
  try{
   const response=await fetch('/api/admin/artists',{credentials:'same-origin',cache:'no-store'});
   const data=await response.json().catch(()=>({}));
   if(!response.ok)throw new Error(data.error||'Could not load artist accounts.');
   renderArtists(Array.isArray(data.artists)?data.artists:[]);
  }catch(error){
   loadStatus.textContent=error.message||'Could not load artist accounts.';
   list.replaceChildren();
  }finally{
   refresh.disabled=false;
  }
 }

 fetch('/api/admin/access',{credentials:'same-origin',cache:'no-store'})
  .then(async response=>{
   const data=await response.json().catch(()=>({}));
   if(!response.ok)throw new Error(data.error||'Administrator access denied.');
   workspace.hidden=false;
   panel.hidden=true;
   loadArtists();
  })
  .catch(error=>{
   status.textContent=error.message||'Administrator access could not be verified.';
   const heading=panel.querySelector('h1');
   if(heading)heading.innerHTML='Access <span>restricted.</span>';
  });

 if(refresh)refresh.addEventListener('click',loadArtists);
})();