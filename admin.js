(function(){
 function zipCrc32(bytes){
  let crc=0xffffffff;
  for(let i=0;i<bytes.length;i++){
   crc^=bytes[i];
   for(let bit=0;bit<8;bit++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);
  }
  return (crc^0xffffffff)>>>0;
 }
 function makeZip(files){
  const encoder=new TextEncoder(),localParts=[],centralParts=[];
  let offset=0;
  const now=new Date(),dosTime=(now.getHours()<<11)|(now.getMinutes()<<5)|Math.floor(now.getSeconds()/2);
  const dosDate=((Math.max(1980,now.getFullYear())-1980)<<9)|((now.getMonth()+1)<<5)|now.getDate();
  files.forEach(file=>{
   const name=encoder.encode(file.name),data=file.bytes instanceof Uint8Array?file.bytes:new Uint8Array(file.bytes);
   const crc=zipCrc32(data),local=new Uint8Array(30+name.length),lv=new DataView(local.buffer);
   lv.setUint32(0,0x04034b50,true);lv.setUint16(4,20,true);lv.setUint16(6,0,true);lv.setUint16(8,0,true);
   lv.setUint16(10,dosTime,true);lv.setUint16(12,dosDate,true);lv.setUint32(14,crc,true);
   lv.setUint32(18,data.length,true);lv.setUint32(22,data.length,true);lv.setUint16(26,name.length,true);lv.setUint16(28,0,true);local.set(name,30);
   localParts.push(local,data);
   const central=new Uint8Array(46+name.length),cv=new DataView(central.buffer);
   cv.setUint32(0,0x02014b50,true);cv.setUint16(4,20,true);cv.setUint16(6,20,true);
   cv.setUint16(8,0,true);cv.setUint16(10,0,true);cv.setUint16(12,dosTime,true);cv.setUint16(14,dosDate,true);
   cv.setUint32(16,crc,true);cv.setUint32(20,data.length,true);cv.setUint32(24,data.length,true);
   cv.setUint16(28,name.length,true);cv.setUint16(30,0,true);cv.setUint16(32,0,true);cv.setUint16(34,0,true);
   cv.setUint16(36,0,true);cv.setUint32(38,0,true);cv.setUint32(42,offset,true);central.set(name,46);
   centralParts.push(central);offset+=local.length+data.length;
  });
  const centralSize=centralParts.reduce((sum,part)=>sum+part.length,0),end=new Uint8Array(22),ev=new DataView(end.buffer);
  ev.setUint32(0,0x06054b50,true);ev.setUint16(4,0,true);ev.setUint16(6,0,true);
  ev.setUint16(8,files.length,true);ev.setUint16(10,files.length,true);ev.setUint32(12,centralSize,true);
  ev.setUint32(16,offset,true);ev.setUint16(20,0,true);
  return new Blob([...localParts,...centralParts,end],{type:'application/zip'});
 }

 const panel=document.getElementById('admin-access-message');
 const status=document.getElementById('admin-access-status');
 const workspace=document.getElementById('admin-content');
 if(!panel||!status||!workspace)return;

 const list=document.getElementById('artist-account-list');
 const loadStatus=document.getElementById('artist-load-status');
 const refresh=document.getElementById('refresh-artists');
 const releaseList=document.getElementById('admin-release-list');
 const releaseStatus=document.getElementById('release-load-status');
 const refreshReleases=document.getElementById('refresh-releases');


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
   const activity=document.createElement('p');
   activity.className='form-note';
   activity.textContent=(Number(artist.release_count||0))+' release(s) · '+(Number(artist.royalty_statement_count||0))+' royalty statement(s) · £'+(Number(artist.total_net_pence||0)/100).toFixed(2)+' recorded net earnings';
   const created=document.createElement('small');
   created.textContent='Account created: '+(artist.created_at?new Date(artist.created_at).toLocaleDateString('en-GB'):'Date unavailable');
   details.append(name,email,state,activity,created);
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


 function renderReleases(releases){
  if(!releaseList)return;
  releaseList.replaceChildren();
  if(!releases.length){releaseStatus.textContent='No release submissions yet.';return;}
  releaseStatus.textContent=releases.length+' release submission'+(releases.length===1?'':'s')+' found (maximum 200 shown).';
  releases.forEach(release=>{
   const item=document.createElement('article');item.className='release-item';
   const details=document.createElement('div');
   const title=document.createElement('strong');title.textContent=release.title||'Untitled release';
   const artist=document.createElement('p');artist.textContent=(release.artist_name||'Artist name not set')+' · '+(release.email||'Email unavailable');
   const meta=document.createElement('p');meta.textContent=(release.release_type||'Release').toUpperCase()+' · '+(release.genre||'')+' · Planned: '+(release.release_date||'Not set');
   const codes=document.createElement('small');codes.textContent='UPC/EAN: '+(release.upc||'Not supplied')+' · © '+(release.copyright_year||'')+' '+(release.copyright_owner||'');
   const current=document.createElement('small');current.textContent='Current status: '+(release.status||'submitted').replace(/_/g,' ');
   const label=document.createElement('label');label.textContent='Release workflow status';
   const select=document.createElement('select');
   [['submitted','Submitted'],['under_review','In review'],['approved','Approved — ready for delivery'],['rejected','Rejected'],['delivered','Sent to distributor'],['live','Live on streaming platforms']].forEach(([value,textValue])=>{const option=document.createElement('option');option.value=value;option.textContent=textValue;select.append(option);});
   select.value=release.status||'submitted';
   const noteLabel=document.createElement('label');noteLabel.textContent='Internal admin notes';
   const notes=document.createElement('textarea');notes.rows=3;notes.maxLength=2000;notes.placeholder='Add review notes (optional)…';notes.value=release.admin_notes||'';
   const save=document.createElement('button');save.type='button';save.className='button button-outline';save.textContent='Save release status';
   const message=document.createElement('small');message.setAttribute('role','status');
   save.addEventListener('click',async()=>{
    save.disabled=true;message.textContent='Saving…';
    try{
     const response=await fetch('/api/admin/releases',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:release.id,status:select.value,admin_notes:notes.value})});
     const data=await response.json().catch(()=>({}));
     if(!response.ok)throw new Error([data.error,data.diagnostic].filter(Boolean).join(' — ')||'Could not save review.');
     message.textContent='Review saved.';
     current.textContent='Current status: '+select.value.replace(/_/g,' ');
    }catch(error){message.textContent=error.message||'Could not save review.';}
    finally{save.disabled=false;}
   });
   const exportRow=document.createElement('div');exportRow.style.marginTop='14px';
   const exportButton=document.createElement('button');exportButton.type='button';exportButton.className='button button-outline';exportButton.textContent='Download release package (.zip)';
   const exportStatus=document.createElement('small');exportStatus.setAttribute('role','status');exportStatus.style.display='block';exportStatus.style.marginTop='6px';
   exportButton.addEventListener('click',async()=>{
    exportButton.disabled=true;exportStatus.textContent='Preparing release package…';
    try{
     const response=await fetch('/api/admin/release-files?release_id='+encodeURIComponent(release.id),{credentials:'same-origin',cache:'no-store'});
     const data=await response.json().catch(()=>({}));
     if(!response.ok)throw new Error(data.error||'Could not load release files.');
     const files=Array.isArray(data.files)?data.files:[];
     if(!files.length)throw new Error('No uploaded audio or artwork is available for this release.');
     const packageFiles=[];
     for(const file of files){
      if(!['audio','artwork'].includes(file.file_type))continue;
      const fileResponse=await fetch('/api/admin/release-file?id='+encodeURIComponent(file.id),{credentials:'same-origin',cache:'no-store'});
      if(!fileResponse.ok)throw new Error('Could not download '+(file.filename||'a release file')+'.');
      packageFiles.push({name:(file.file_type==='audio'?'Audio/':'Artwork/')+(file.filename||file.file_type),bytes:new Uint8Array(await fileResponse.arrayBuffer())});
     }
     if(!packageFiles.length)throw new Error('No supported audio or artwork files were found.');
     const metadata={
      label:'NXT Records',release_id:release.id,title:release.title||'',artist:release.artist_name||'',
      artist_email:release.email||'',release_type:release.release_type||'',genre:release.genre||'',
      planned_release_date:release.release_date||'',upc_ean:release.upc||'',
      copyright_year:release.copyright_year||'',copyright_owner:release.copyright_owner||'',
      label_status:release.status||'',exported_at:new Date().toISOString(),
      note:'This package contains files and metadata stored by NXT Records. Confirm distributor-specific requirements before delivery.'
     };
     packageFiles.unshift({name:'release-metadata.json',bytes:new TextEncoder().encode(JSON.stringify(metadata,null,2))});
     const blob=makeZip(packageFiles),url=URL.createObjectURL(blob),link=document.createElement('a');
     const safeTitle=(release.title||'release').replace(/[^A-Za-z0-9_-]+/g,'-').replace(/^-+|-+$/g,'').slice(0,80)||'release';
     link.href=url;link.download='NXT-Records-'+safeTitle+'-package.zip';document.body.append(link);link.click();link.remove();
     setTimeout(()=>URL.revokeObjectURL(url),60000);
     exportStatus.textContent='Package created with '+(packageFiles.length-1)+' release file(s) and metadata.';
    }catch(error){exportStatus.textContent=error.message||'Could not create release package.';}
    finally{exportButton.disabled=false;}
   });
   exportRow.append(exportButton,exportStatus);details.append(exportRow);
   const filesHeading=document.createElement('strong');filesHeading.textContent='Uploaded release files';
   filesHeading.style.display='block';filesHeading.style.marginTop='18px';
   const filesStatus=document.createElement('small');filesStatus.textContent='Loading uploaded files…';filesStatus.setAttribute('role','status');
   const filesBox=document.createElement('div');filesBox.className='release-files-admin';
   details.append(filesHeading,filesStatus,filesBox);
   fetch('/api/admin/release-files?release_id='+encodeURIComponent(release.id),{credentials:'same-origin',cache:'no-store'})
    .then(async response=>{const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||'Could not load files.');return data;})
    .then(data=>{
     filesBox.replaceChildren();
     const files=Array.isArray(data.files)?data.files:[];
     filesStatus.textContent=files.length?files.length+' file'+(files.length===1?'':'s')+' uploaded.':'No audio or artwork uploaded yet.';
     const checksHeading=document.createElement('strong');checksHeading.textContent='Basic release-readiness checks';checksHeading.style.display='block';checksHeading.style.marginTop='14px';
     const checksList=document.createElement('ul');checksList.style.margin='8px 0 14px';checksList.style.paddingLeft='20px';
     const hasAudio=files.some(file=>file.file_type==='audio');
     const hasArtwork=files.some(file=>file.file_type==='artwork'&&(file.content_type||'').startsWith('image/'));
     const checks=[
      ['Release title',!!(release.title&&release.title.trim())],
      ['Release type',!!(release.release_type&&release.release_type.trim())],
      ['Genre',!!(release.genre&&release.genre.trim())],
      ['Planned release date',!!(release.release_date&&/^\d{4}-\d{2}-\d{2}$/.test(release.release_date))],
      ['Copyright year',!!release.copyright_year],
      ['Copyright owner',!!(release.copyright_owner&&release.copyright_owner.trim())],
      ['Audio file uploaded',hasAudio],
      ['Cover artwork uploaded',hasArtwork]
     ];
     checks.forEach(([name,passed])=>{const entry=document.createElement('li');entry.textContent=(passed?'✓ ':'Needs attention — ')+name;checksList.append(entry);});
     const passed=checks.filter(check=>check[1]).length;
     const readiness=document.createElement('small');readiness.textContent=passed+' of '+checks.length+' basic checks passed. '+(passed===checks.length?'Basic checks complete — this is not a guarantee of distributor acceptance.':'Complete the missing items before approving for delivery.');
     readiness.style.display='block';
     filesBox.append(checksHeading,checksList,readiness);
     files.forEach(file=>{
      const row=document.createElement('div');row.className='admin-file-item';
      const info=document.createElement('div');
      const name=document.createElement('strong');name.textContent=(file.file_type==='audio'?'Audio · ':'Artwork · ')+(file.filename||'Uploaded file');
      const size=document.createElement('small');size.textContent=(Number(file.size_bytes||0)/1024/1024).toFixed(2)+' MB';
      info.append(name,size);
      const url='/api/admin/release-file?id='+encodeURIComponent(file.id);
      const link=document.createElement('a');link.href=url;link.target='_blank';link.rel='noopener';link.textContent='Open / download';link.className='button button-outline';
      row.append(info,link);
      if(file.file_type==='audio'){
       const audio=document.createElement('audio');audio.controls=true;audio.preload='none';audio.src=url;audio.style.display='block';audio.style.width='100%';audio.style.marginTop='10px';row.append(audio);
      }else if((file.content_type||'').startsWith('image/')){
       const image=document.createElement('img');image.src=url;image.alt='Cover artwork for '+(release.title||'release');image.loading='lazy';image.style.display='block';image.style.maxWidth='180px';image.style.maxHeight='180px';image.style.objectFit='contain';image.style.marginTop='10px';row.append(image);
      }
      filesBox.append(row);
     });
    })
    .catch(error=>{filesStatus.textContent=error.message||'Could not load uploaded files.';});
      details.append(title,artist,meta,codes,current,label,select,noteLabel,notes,save,message);
   item.append(details);releaseList.append(item);
  });
 }
 async function loadReleases(){
  if(!releaseList)return;
  releaseStatus.textContent='Loading release submissions…';
  if(refreshReleases)refreshReleases.disabled=true;
  try{
   const response=await fetch('/api/admin/releases',{credentials:'same-origin',cache:'no-store'});
   const data=await response.json().catch(()=>({}));
   if(!response.ok)throw new Error(data.error||'Could not load release submissions.');
   renderReleases(Array.isArray(data.releases)?data.releases:[]);
  }catch(error){releaseStatus.textContent=error.message||'Could not load release submissions.';releaseList.replaceChildren();}
  finally{if(refreshReleases)refreshReleases.disabled=false;}
 }
 const deliveryList=document.getElementById('delivery-release-list');
 const deliveryStatus=document.getElementById('delivery-load-status');
 const refreshDelivery=document.getElementById('refresh-delivery');

 function renderDeliveryCentre(releases){
  if(!deliveryList)return;
  deliveryList.replaceChildren();
  if(!releases.length){deliveryStatus.textContent='No approved releases are waiting for delivery.';return;}
  deliveryStatus.textContent=releases.length+' approved or delivered release'+(releases.length===1?'':'s')+' available.';
  releases.forEach(release=>{
   const item=document.createElement('article');item.className='release-item';
   const title=document.createElement('strong');title.textContent=release.title||'Untitled release';
   const artist=document.createElement('p');artist.textContent=(release.artist_name||'Artist not set')+' · '+(release.email||'');
   const meta=document.createElement('p');meta.textContent=(release.release_type||'Release').toUpperCase()+' · '+(release.genre||'')+' · Planned '+(release.release_date||'Not set');
   const codes=document.createElement('small');codes.textContent='UPC/EAN: '+(release.upc||'Not supplied')+' · © '+(release.copyright_year||'')+' '+(release.copyright_owner||'');
   const current=document.createElement('small');current.textContent='Label status: '+(release.status||'approved').replace(/_/g,' ');
   const form=document.createElement('div');form.className='delivery-form';form.style.marginTop='14px';
   const makeField=(labelText,value,placeholder,maxLength)=>{
    const label=document.createElement('label');label.textContent=labelText;
    const input=document.createElement('input');input.type='text';input.value=value||'';input.placeholder=placeholder;input.maxLength=maxLength;
    label.append(input);form.append(label);return input;
   };
   const distributor=makeField('Distributor name',release.distributor_name,'e.g. Distribeats',120);
   const reference=makeField('Distributor submission reference',release.distributor_reference,'Enter the reference supplied by your distributor',160);
   const platformField=makeField('Streaming platforms (only once confirmed live)',release.platforms,'e.g. Spotify, Apple Music, YouTube Music',500);
   const statusLabel=document.createElement('label');statusLabel.textContent='External delivery status';
   const select=document.createElement('select');
   [['not_submitted','Not submitted'],['submitted','Submitted to distributor'],['accepted','Accepted by distributor'],['delivered','Delivered to platforms'],['live','Confirmed live'],['rejected','Rejected by distributor']].forEach(([value,labelText])=>{const option=document.createElement('option');option.value=value;option.textContent=labelText;select.append(option);});
   select.value=release.delivery_status||'not_submitted';statusLabel.append(select);form.append(statusLabel);
   const noteLabel=document.createElement('label');noteLabel.textContent='Delivery notes';
   const notes=document.createElement('textarea');notes.rows=3;notes.maxLength=2000;notes.placeholder='Optional internal notes…';notes.value=release.delivery_notes||'';noteLabel.append(notes);form.append(noteLabel);
   const warning=document.createElement('small');warning.textContent='Only update this record after checking the distributor’s actual portal or confirmation. Saving here does not send files to a distributor.';warning.style.display='block';warning.style.margin='10px 0';
   const historyHeading=document.createElement('strong');historyHeading.textContent='Delivery history';historyHeading.style.display='block';historyHeading.style.marginTop='18px';
   const historyList=document.createElement('div');historyList.className='delivery-history';historyList.setAttribute('aria-live','polite');
   const loadHistory=async()=>{
    historyList.textContent='Loading delivery history…';
    try{
     const response=await fetch('/api/admin/delivery-history?release_id='+encodeURIComponent(release.id),{credentials:'same-origin',cache:'no-store'});
     const data=await response.json().catch(()=>({}));
     if(!response.ok)throw new Error(data.error||'Could not load delivery history.');
     historyList.replaceChildren();
     const events=Array.isArray(data.events)?data.events:[];
     if(!events.length){historyList.textContent='No delivery changes recorded yet.';return;}
     events.forEach(event=>{
      const entry=document.createElement('div');entry.className='delivery-history-entry';entry.style.borderLeft='2px solid #777';entry.style.padding='7px 0 7px 12px';entry.style.margin='8px 0';
      const statusText=document.createElement('strong');statusText.textContent=(event.delivery_status||'unknown').replace(/_/g,' ');
      const date=document.createElement('small');date.textContent=event.created_at?new Date(event.created_at).toLocaleString():'Date unavailable';
      const by=document.createElement('small');by.textContent='Saved by '+(event.changed_by_email||'administrator');
      const detail=document.createElement('p');detail.textContent=[event.distributor_name,event.distributor_reference,event.platforms,event.notes].filter(Boolean).join(' · ');
      entry.append(statusText,date,by);if(detail.textContent)entry.append(detail);historyList.append(entry);
     });
    }catch(error){historyList.textContent=error.message||'Could not load delivery history.';}
   };
   loadHistory();
   const save=document.createElement('button');save.type='button';save.className='button button-outline';save.textContent='Save delivery record';
   const message=document.createElement('small');message.setAttribute('role','status');message.style.display='block';message.style.marginTop='8px';
   save.addEventListener('click',async()=>{
    save.disabled=true;message.textContent='Saving delivery record…';
    try{
     const response=await fetch('/api/admin/delivery-centre',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({release_id:release.id,distributor_name:distributor.value,distributor_reference:reference.value,delivery_status:select.value,platforms:platformField.value,notes:notes.value})});
     const data=await response.json().catch(()=>({}));
     if(!response.ok)throw new Error(data.error||'Could not save delivery record.');
     message.textContent='Delivery record saved.';
     current.textContent='Label status: '+(select.value==='live'?'live':select.value==='delivered'?'delivered':'approved');
     await loadHistory();
    }catch(error){message.textContent=error.message||'Could not save delivery record.';}
    finally{save.disabled=false;}
   });
   form.append(warning,save,message,historyHeading,historyList);
   item.append(title,artist,meta,codes,current,form);
   deliveryList.append(item);
  });
 }
 async function loadDeliveryCentre(){
  if(!deliveryList)return;
  deliveryStatus.textContent='Loading approved releases…';
  if(refreshDelivery)refreshDelivery.disabled=true;
  try{
   const response=await fetch('/api/admin/delivery-centre',{credentials:'same-origin',cache:'no-store'});
   const data=await response.json().catch(()=>({}));
   if(!response.ok)throw new Error(data.error||'Could not load delivery centre.');
   renderDeliveryCentre(Array.isArray(data.releases)?data.releases:[]);
  }catch(error){deliveryStatus.textContent=error.message||'Could not load delivery centre.';deliveryList.replaceChildren();}
  finally{if(refreshDelivery)refreshDelivery.disabled=false;}
 }

 async function loadOnceConnection(){
  const onceStatus=document.getElementById('once-connection-status');
  const onceDetails=document.getElementById('once-account-details');
  const onceRefresh=document.getElementById('refresh-once');
  if(!onceStatus||!onceDetails)return;
  onceStatus.textContent='Checking ONCE connection…';
  onceDetails.replaceChildren();
  if(onceRefresh)onceRefresh.disabled=true;
  try{
   const response=await fetch('/api/admin/once/connection',{credentials:'same-origin',cache:'no-store'});
   const data=await response.json().catch(()=>({}));
   if(!response.ok||!data.success)throw new Error(data.error||'Could not verify ONCE connection.');
   const account=data.account&&data.account.profile?data.account.profile:{};
   const credits=data.credits||{};
   const balance=Number(credits.balance||0);
   onceStatus.textContent='Connected to ONCE successfully.';
   const card=document.createElement('article');card.className='release-item';
   const heading=document.createElement('strong');heading.textContent='ONCE account';
   const email=document.createElement('p');email.textContent=account.email||'Email unavailable';
   const id=document.createElement('small');id.textContent='Account ID: '+(account.id||'Unavailable');
   const creditHeading=document.createElement('strong');creditHeading.textContent='Available credits: '+balance;
   creditHeading.style.display='block';creditHeading.style.marginTop='12px';
   const usage=document.createElement('p');usage.textContent='Credits used: '+Number(credits.aggregates&&credits.aggregates.usedTotal||0)+' · Credits purchased: '+Number(credits.aggregates&&credits.aggregates.purchasedTotal||0);
   const note=document.createElement('small');note.textContent=balance>0?'Credits are available. A quote will be required before any release is submitted.':'No credits are currently available. No release can be submitted until credits are added.';
   card.append(heading,email,id,creditHeading,usage,note);onceDetails.append(card);
  }catch(error){
   onceStatus.textContent=error.message||'Could not verify ONCE connection.';
  }finally{
   if(onceRefresh)onceRefresh.disabled=false;
  }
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


 const royaltyStatus=document.getElementById('royalty-load-status');
 const royaltyList=document.getElementById('royalty-entry-list');
 const royaltyRelease=document.getElementById('royalty-release');
 const royaltyPeriod=document.getElementById('royalty-period');
 const royaltyGross=document.getElementById('royalty-gross');
 const royaltyDeductions=document.getElementById('royalty-deductions');
 const royaltyNotes=document.getElementById('royalty-notes');
 const royaltyNet=document.getElementById('royalty-net-preview');
 const royaltySave=document.getElementById('save-royalty');
 const royaltySaveStatus=document.getElementById('royalty-save-status');
 function updateRoyaltyPreview(){
  const gross=Number(royaltyGross.value)||0,deductions=Number(royaltyDeductions.value)||0;
  royaltyNet.textContent='Artist net: £'+Math.max(0,gross-deductions).toFixed(2);
 }
 async function loadRoyalties(){
  if(!royaltyList)return;
  royaltyStatus.textContent='Loading royalty records…';
  try{
   const response=await fetch('/api/admin/royalties',{credentials:'same-origin',cache:'no-store'});
   const data=await response.json().catch(()=>({}));
   if(!response.ok)throw new Error(data.error||'Could not load royalty records.');
   const previous=royaltyRelease.value;
   royaltyRelease.replaceChildren(new Option('Choose a release',''));
   (data.releases||[]).forEach(release=>royaltyRelease.add(new Option((release.title||'Untitled')+' — '+(release.artist_name||release.email||'Artist'),release.id)));
   if(previous)royaltyRelease.value=previous;
   royaltyList.replaceChildren();
   const entries=Array.isArray(data.entries)?data.entries:[];
   royaltyStatus.textContent=entries.length?entries.length+' royalty entries recorded.':'No royalty entries recorded yet.';
   entries.forEach(entry=>{
    const card=document.createElement('article');card.className='release-item';
    const heading=document.createElement('strong');heading.textContent=(entry.release_title||'Release')+' — '+(entry.artist_name||entry.email||'Artist');
    const period=document.createElement('p');period.textContent='Reporting period: '+entry.period;
    const amounts=document.createElement('p');amounts.textContent='Gross £'+(entry.gross_amount/100).toFixed(2)+' · Deductions £'+(entry.deductions/100).toFixed(2)+' · Net £'+(entry.net_amount/100).toFixed(2);
    const state=document.createElement('small');state.textContent='Payment status: '+entry.payment_status+' · Currency: '+entry.currency;
    card.append(heading,period,amounts,state);
    if(entry.paid_at){const paid=document.createElement('small');paid.textContent='Paid on '+new Date(entry.paid_at).toLocaleDateString();card.append(paid);}
    if(entry.notes){const note=document.createElement('p');note.textContent=entry.notes;card.append(note);}
    if(entry.payment_status==='unpaid'){
     const paidButton=document.createElement('button');paidButton.type='button';paidButton.className='button button-outline';paidButton.textContent='Mark as paid';
     paidButton.addEventListener('click',async()=>{
      if(!window.confirm('Mark this royalty entry as paid? Only do this after the artist has actually been paid.'))return;
      paidButton.disabled=true;
      try{
       const response=await fetch('/api/admin/royalties',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'mark_paid',id:entry.id})});
       const result=await response.json().catch(()=>({}));
       if(!response.ok)throw new Error(result.error||'Could not update payment status.');
       await loadRoyalties();
      }catch(error){paidButton.disabled=false;window.alert(error.message||'Could not update payment status.');}
     });
     card.append(paidButton);
    }
    royaltyList.append(card);
   });
  }catch(error){royaltyStatus.textContent=error.message||'Could not load royalty records.';}
 }
 if(royaltyGross&&royaltyDeductions){royaltyGross.addEventListener('input',updateRoyaltyPreview);royaltyDeductions.addEventListener('input',updateRoyaltyPreview);}
 if(royaltySave)royaltySave.addEventListener('click',async()=>{
  royaltySave.disabled=true;royaltySaveStatus.textContent='Saving…';
  try{
   const response=await fetch('/api/admin/royalties',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({release_id:royaltyRelease.value,period:royaltyPeriod.value,gross_amount:royaltyGross.value,deductions:royaltyDeductions.value,notes:royaltyNotes.value})});
   const data=await response.json().catch(()=>({}));
   if(!response.ok)throw new Error(data.error||'Could not save royalty entry.');
   royaltySaveStatus.textContent='Royalty entry saved.';
   royaltyGross.value='';royaltyDeductions.value='0.00';royaltyNotes.value='';updateRoyaltyPreview();
   await loadRoyalties();
  }catch(error){royaltySaveStatus.textContent=error.message||'Could not save royalty entry.';}
  finally{royaltySave.disabled=false;}
 });
 const refreshRoyalties=document.getElementById('refresh-royalties');
 if(refreshRoyalties)refreshRoyalties.addEventListener('click',loadRoyalties);


 let adminChatSelected='',adminChatLast='',adminChatTimer=null;
 const chatConversations=document.getElementById('admin-chat-conversations');
 const chatMessages=document.getElementById('admin-chat-messages');
 const chatStatus=document.getElementById('admin-chat-status');
 const chatForm=document.getElementById('admin-chat-form');
 function renderAdminChatMessages(messages){
  if(!chatMessages)return;
  messages.forEach(item=>{
   if(chatMessages.querySelector('[data-chat-id="'+CSS.escape(item.id)+'"]'))return;
   const bubble=document.createElement('div');bubble.className='nxt-chat-bubble '+(item.sender_role==='admin'?'from-team':'from-artist');bubble.dataset.chatId=item.id;
   const who=document.createElement('small');who.textContent=item.sender_role==='admin'?'NXT Records':'Artist';
   const body=document.createElement('p');body.textContent=item.message;
   const time=document.createElement('time');time.dateTime=item.created_at;time.textContent=new Date(item.created_at).toLocaleString('en-GB',{dateStyle:'short',timeStyle:'short'});
   bubble.append(who,body,time);chatMessages.append(bubble);
  });
  chatMessages.scrollTop=chatMessages.scrollHeight;
 }
 async function loadAdminChatList(){
  if(!chatConversations)return;
  try{
   const response=await fetch('/api/admin/chat',{credentials:'same-origin',cache:'no-store'});const data=await response.json().catch(()=>({}));
   if(!response.ok)throw new Error(data.error||'Could not load conversations.');
   const conversations=Array.isArray(data.conversations)?data.conversations:[];
   chatConversations.replaceChildren();
   if(!conversations.length){chatConversations.textContent='No artist conversations yet.';return;}
   conversations.forEach(c=>{
    const button=document.createElement('button');button.type='button';button.className='nxt-chat-conversation'+(c.id===adminChatSelected?' active':'');
    const name=document.createElement('strong');name.textContent=c.artist_name||c.email||'Artist account';
    const preview=document.createElement('small');preview.textContent=(c.last_message_role==='artist'?'● New message · ':'')+(c.last_message||'No messages yet');
    button.append(name,preview);button.addEventListener('click',()=>selectAdminChat(c.id,c.artist_name||c.email||'Artist'));chatConversations.append(button);
   });
   if(!adminChatSelected&&conversations.length)selectAdminChat(conversations[0].id,conversations[0].artist_name||conversations[0].email||'Artist');
  }catch(error){if(chatStatus)chatStatus.textContent=error.message||'Could not load conversations.';}
 }
 async function pollAdminChat(){
  if(!adminChatSelected)return;
  try{
   const url='/api/admin/chat?conversation_id='+encodeURIComponent(adminChatSelected)+(adminChatLast?'&after='+encodeURIComponent(adminChatLast):'');
   const response=await fetch(url,{credentials:'same-origin',cache:'no-store'});const data=await response.json().catch(()=>({}));
   if(!response.ok)throw new Error(data.error||'Could not load messages.');
   renderAdminChatMessages(Array.isArray(data.messages)?data.messages:[]);
   if(chatStatus)chatStatus.textContent='Conversation connected · Updates automatically.';
  }catch(error){if(chatStatus)chatStatus.textContent=error.message||'Chat connection interrupted.';}
 }
 function selectAdminChat(id,name){
  adminChatSelected=id;adminChatLast='';if(chatMessages)chatMessages.replaceChildren();
  if(chatStatus)chatStatus.textContent='Chatting with '+name;
  if(chatForm)chatForm.querySelector('button').disabled=false;
  loadAdminChatList();pollAdminChat();
 }
 if(chatForm)chatForm.addEventListener('submit',async event=>{
  event.preventDefault();const input=document.getElementById('admin-chat-input'),button=chatForm.querySelector('button'),message=input.value.trim();
  if(!adminChatSelected||!message)return;button.disabled=true;
  try{
   const response=await fetch('/api/admin/chat',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({conversation_id:adminChatSelected,message})});
   const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||'Reply could not be sent.');
   input.value='';if(data.message)renderAdminChatMessages([data.message]);if(chatStatus)chatStatus.textContent='Reply sent.';
   await loadAdminChatList();
  }catch(error){if(chatStatus)chatStatus.textContent=error.message||'Reply could not be sent.';}
  finally{button.disabled=!adminChatSelected;}
 });
 const chatRefresh=document.getElementById('admin-chat-refresh');if(chatRefresh)chatRefresh.addEventListener('click',loadAdminChatList);


 let publicSupportSelected='',publicSupportLast='';
 const publicSupportList=document.getElementById('public-support-list'),publicSupportMessages=document.getElementById('public-support-messages'),publicSupportStatus=document.getElementById('public-support-status'),publicSupportForm=document.getElementById('public-support-reply');
 function renderPublicSupportMessages(items){if(!publicSupportMessages)return;items.forEach(m=>{if(publicSupportMessages.querySelector('[data-chat-id="'+CSS.escape(m.id)+'"]'))return;const b=document.createElement('div');b.className='nxt-chat-bubble '+(m.sender_role==='admin'?'from-team':m.sender_role==='assistant'?'from-ai':'from-artist');b.dataset.chatId=m.id;const who=document.createElement('small');who.textContent=m.sender_role==='admin'?'NXT Records':m.sender_role==='assistant'?'AI support':'Visitor';const p=document.createElement('p');p.textContent=m.message;const t=document.createElement('time');t.textContent=new Date(m.created_at).toLocaleString('en-GB',{dateStyle:'short',timeStyle:'short'});b.append(who,p,t);publicSupportMessages.append(b);publicSupportLast=m.created_at;});publicSupportMessages.scrollTop=publicSupportMessages.scrollHeight;}
 async function loadPublicSupportList(){if(!publicSupportList)return;try{const r=await fetch('/api/admin/public-support',{credentials:'same-origin',cache:'no-store'}),d=await r.json();if(!r.ok)throw new Error(d.error||'Could not load public support.');publicSupportList.replaceChildren();const items=d.conversations||[];if(!items.length){publicSupportList.textContent='No visitor messages yet.';return;}items.forEach(c=>{const b=document.createElement('button');b.type='button';b.className='nxt-chat-conversation'+(c.id===publicSupportSelected?' active':'');const name=document.createElement('strong');name.textContent=c.visitor_name||'Website visitor';const detail=document.createElement('small');detail.textContent=(c.human_requested?'⚠ HUMAN SUPPORT REQUESTED · ':'')+(c.visitor_email?c.visitor_email+' · ':'')+(c.last_sender==='visitor'?'New message · ':'')+(c.last_message||'No messages');b.append(name,detail);b.addEventListener('click',()=>selectPublicSupport(c.id,c.visitor_name||'Website visitor'));publicSupportList.append(b);});if(!publicSupportSelected)selectPublicSupport(items[0].id,items[0].visitor_name||'Website visitor');}catch(e){publicSupportList.textContent=e.message||'Unable to load visitor messages.';}}
 async function pollPublicSupport(){if(!publicSupportSelected)return;try{const r=await fetch('/api/admin/public-support?conversation_id='+encodeURIComponent(publicSupportSelected)+(publicSupportLast?'&after='+encodeURIComponent(publicSupportLast):''),{credentials:'same-origin',cache:'no-store'}),d=await r.json();if(!r.ok)throw new Error(d.error||'Could not load messages.');renderPublicSupportMessages(d.messages||[]);if(publicSupportStatus)publicSupportStatus.textContent='Public support conversation · Updates automatically.';}catch(e){if(publicSupportStatus)publicSupportStatus.textContent=e.message||'Chat unavailable.';}}
 function selectPublicSupport(id,name){publicSupportSelected=id;publicSupportLast='';publicSupportMessages.replaceChildren();publicSupportStatus.textContent='Chatting with '+name;publicSupportForm.querySelector('button').disabled=false;loadPublicSupportList();pollPublicSupport();}
 if(publicSupportForm)publicSupportForm.addEventListener('submit',async e=>{e.preventDefault();const input=document.getElementById('public-support-reply-text'),button=publicSupportForm.querySelector('button'),message=input.value.trim();if(!message||!publicSupportSelected)return;button.disabled=true;try{const r=await fetch('/api/admin/public-support',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({conversation_id:publicSupportSelected,message})}),d=await r.json();if(!r.ok)throw new Error(d.error||'Reply failed.');input.value='';if(d.message)renderPublicSupportMessages([d.message]);publicSupportStatus.textContent='Reply sent.';loadPublicSupportList();}catch(e){publicSupportStatus.textContent=e.message||'Reply failed.';}finally{button.disabled=!publicSupportSelected;}});
 const publicSupportRefresh=document.getElementById('public-support-refresh');if(publicSupportRefresh)publicSupportRefresh.addEventListener('click',loadPublicSupportList);

 fetch('/api/admin/access',{credentials:'same-origin',cache:'no-store'})
  .then(async response=>{
   const data=await response.json().catch(()=>({}));
   if(!response.ok)throw new Error(data.error||'Administrator access denied.');
   workspace.hidden=false;
   panel.hidden=true;
   loadArtists();
   loadReleases();
   loadDeliveryCentre();
   loadRoyalties();
   loadPublicSupportList();
   setInterval(()=>{loadPublicSupportList();pollPublicSupport();},3000);
   loadAdminChatList();
   adminChatTimer=setInterval(()=>{loadAdminChatList();pollAdminChat();},2500);
  })
  .catch(error=>{
   status.textContent=error.message||'Administrator access could not be verified.';
   const heading=panel.querySelector('h1');
   if(heading)heading.innerHTML='Access <span>restricted.</span>';
  });

 const refreshOnce=document.getElementById('refresh-once');
 if(refreshOnce)refreshOnce.addEventListener('click',loadOnceConnection);
 if(refresh)refresh.addEventListener('click',loadArtists);
 if(refreshReleases)refreshReleases.addEventListener('click',loadReleases);
 if(refreshDelivery)refreshDelivery.addEventListener('click',loadDeliveryCentre);
})();