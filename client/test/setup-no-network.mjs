globalThis.fetch = async input => {
  const url = input instanceof Request ? input.url : String(input);
  throw new Error(`unit test không được gọi mạng thật: ${url}, hãy mock fetch`);
};
