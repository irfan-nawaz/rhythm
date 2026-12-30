# Change the order of exercises in a routine

Dragging an exercise up or down used to send the whole routine again. `PUT /api/routines/:id/order` only sends the new order: the current places in the order you want them, so [1, 0, 2] swaps the first two.
