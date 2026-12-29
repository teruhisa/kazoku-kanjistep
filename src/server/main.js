import { createAppServer } from './createAppServer.js';

const PORT = Number(process.env.PORT || 3456);
const HOST = process.env.HOST || '127.0.0.1';

const { server } = createAppServer();
server.listen(PORT, HOST, () => {
  console.log(`Kanji Learner running at http://${HOST}:${PORT}`);
  console.log(`10->3 Design Prototype Studio at http://${HOST}:${PORT}/prototypes`);
});
