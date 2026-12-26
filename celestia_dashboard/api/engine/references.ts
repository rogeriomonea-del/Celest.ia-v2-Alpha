import { engineJobs, notAllowed } from '../../server/engineJobs.js'

const handle = engineJobs('references')
export { handle as GET, handle as POST, handle as DELETE, notAllowed as PUT, notAllowed as PATCH }
