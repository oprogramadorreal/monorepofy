/** An error whose message is written for the person or agent who will read it. */
export class Problem extends Error {
  constructor(message) {
    super(message)
    this.name = 'Problem'
    // Orca hands the code and the message of an error from the worker to the panel.
    this.code = 'action_failed'
  }
}
