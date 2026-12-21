// 양말 트리 그림을 따로 그리는 일꾼 (봇이 멈추지 않게)
const { parentPort } = require('worker_threads');
const tree = require('./sockTree');

parentPort.on('message', ({ id, kind, list, userId, page }) => {
  try {
    const buf = kind === 'gif' ? tree.renderHangGif(list, userId) : tree.renderPage(list, page);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);
    parentPort.postMessage({ id, ok: true, buf: ab }, [ab]);
  } catch (err) {
    parentPort.postMessage({ id, ok: false, error: err.message });
  }
});
