// Match the same plain host tags and scalar attributes in both writers.
// Forms, links, images, metadata and custom elements stay with React.
export const tags = new Set(('article aside b blockquote code dd div dl dt em figcaption figure footer ' +
  'h1 h2 h3 h4 h5 h6 header i li main nav ol p section small span strong td th time tr ul').split(' '))
export const fields = /^(?:id|role|title|className|(?:data|aria)-[a-z][a-z0-9_-]*)$/
