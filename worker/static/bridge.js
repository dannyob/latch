// Injected into sandboxed iframe srcdoc.
// Intercepts link clicks and resource loads, communicates via postMessage.

document.addEventListener('click', function(e) {
  var a = e.target.closest('a');
  if (!a) return;
  var href = a.getAttribute('href');
  if (!href) return;
  e.preventDefault();

  if (href.startsWith('http://') || href.startsWith('https://')) {
    parent.postMessage({ type: 'external', href: href }, '*');
  } else {
    parent.postMessage({ type: 'navigate', href: href }, '*');
  }
});

window.addEventListener('message', function(e) {
  if (!e.data || e.data.type !== 'resource-response') return;
  var imgs = document.querySelectorAll('img[data-latch-src="' + e.data.src + '"]');
  imgs.forEach(function(img) { img.src = e.data.blobUrl; });
});

document.addEventListener('DOMContentLoaded', function() {
  document.querySelectorAll('img').forEach(function(img) {
    var src = img.getAttribute('src');
    if (src && !src.startsWith('data:') && !src.startsWith('blob:') && !src.startsWith('http')) {
      img.setAttribute('data-latch-src', src);
      img.removeAttribute('src');
      parent.postMessage({ type: 'resource', src: src }, '*');
    }
  });
});
