// -------------------------------------------------------
// UTILS: Utils for testing schema name validity

// Toggle demo mode on/off
// export const demoMode = false
export const demoConfig = 'config-01.10.json'

// True if a config revision "MM.mm" (e.g. "01.10") is >= min (e.g. "01.09")
export const revisionAtLeast = (rev, min) => {
  const parse = (r) => (typeof r === 'string' && /^\d{2}\.\d{2}$/.test(r) ? r.split('.').map(Number) : null)
  const a = parse(rev)
  const b = parse(min)
  if (!a || !b) return false
  return a[0] !== b[0] ? a[0] > b[0] : a[1] >= b[1]
}

export const regexUISchemaPublic = new RegExp(
  /^uischema-\d{2}\.\d{2}\.json/,
  'g'
)

export const regexSchemaPublic = new RegExp(/^schema-\d{2}\.\d{2}\.json/, 'g')

export const isValidUISchema = (file) => {
  const regexUiSchema = new RegExp('uischema-\\d{2}\\.\\d{2}\\.json', 'g')
  return regexUiSchema.test(file)
}

export const isValidSchema = (file) => {
  const regexSchema = new RegExp('schema-\\d{2}\\.\\d{2}\\.json', 'g')
  return regexSchema.test(file)
}

export const isValidConfig = (file) => {
  const regexConfig = new RegExp('config-\\d{2}\\.\\d{2}.{0,35}\\.json', 'g')
  return regexConfig.test(file)
}

// Non-revisioned files (e.g. webcan-settings-v1.json + webcan-settings-schema-v1.json)
// can be uploaded too, but never trigger the embedded schema auto-load
export const isGenericConfig = (file) => /\.json$/i.test(file)

export const isGenericSchema = (file) => /schema.*\.json$/i.test(file)

export const isGenericUISchema = (file) => /uischema.*\.json$/i.test(file)

export const getFileType = (dropdown) => {
  let type = ''
  switch (true) {
    case dropdown == 'Presentation Mode':
      type = 'uischema'
      break
    case dropdown == 'Rule Schema':
      type = 'schema'
      break
    case dropdown == 'Configuration File':
      type = 'config'
      break
    case dropdown == 'Previous Configuration File':
      type = 'config-review'
      break
    default:
      type = 'invalid'
  }
  return type
}

// load local embedded schema files for user convenience
export const loadFile = (fileName) => {
  try {
    const schema = require(`./schema/${fileName.split(' | ')[1]}/${
      fileName.split(' ')[0]
    }`)
    return schema
  } catch (e) {
    console.log(e)
      return null
  }
}

