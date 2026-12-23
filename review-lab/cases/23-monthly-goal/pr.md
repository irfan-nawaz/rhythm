# Add to a goal every month by itself

"₹2,000 towards the trip on the 1st of every month." `PUT /api/money/goals/:id/monthly` sets the amount (null stops it), and the scheduler adds it.

If the scheduler was down on the 1st, it adds the amount when it's back, once. Goals that follow an account can't have this.
