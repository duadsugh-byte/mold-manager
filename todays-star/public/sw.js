// 오프라인에서도 열리도록: 화면 파일은 네트워크 우선, 실패하면 저장본, 이미지는 저장본 우선
const C='star-v1';
self.addEventListener('install',e=>{self.skipWaiting()});
self.addEventListener('activate',e=>{e.waitUntil(clients.claim())});
self.addEventListener('fetch',e=>{
  const u=new URL(e.request.url);
  if(e.request.method!=='GET'||u.origin!==location.origin||u.pathname.startsWith('/api/')||u.pathname.startsWith('/media/'))return;
  const img=u.pathname.startsWith('/img/');
  e.respondWith((async()=>{
    const c=await caches.open(C);
    if(img){const h=await c.match(e.request);if(h)return h}
    try{const r=await fetch(e.request);if(r.ok)c.put(e.request,r.clone());return r}
    catch(err){const h=await c.match(e.request)||await c.match('/index.html');if(h)return h;throw err}
  })());
});
