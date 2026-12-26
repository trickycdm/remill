It's a Tuesday morning. Nine people are in a room turning an ambiguous problem into forty tickets, so the work can be distributed across 3 teams of six people. They are good tickets. Well-formed, sized, sequenced, with the dependencies mapped and the edge cases anticipated. Ten days later the first pull requests land and everyone realises the shape of the thing was wrong, because until that morning nobody had actually seen it.

Meanwhile, one floor down, somebody with the same brief and a decent AI setup had a working version a couple days after the kick off meeting.

You have probably been in that big meeting room. You might have been the one who booked it....

## Where cost moves to, spoiler, it is not a fixed location

The prevailing wisdom right now is that the cost of building software has collapsed, and that the cost centre has moved. Engineering used to be the expensive part. Now code is cheap, so the expense has relocated to coordination. Alignment. Communication overhead. The coordination tax.

That story is half right, but without the other half, it is hard to fix. It treats the bottleneck as a thing that has moved once, from one fixed place to another fixed place, and it invites you to redesign your entire organisation around its new address. But the bottleneck doesn't have an address anymore. It moves depending on where in the development lifecycle, and it moves fast enough that any process you build around a single location will be wrong most of the time.

## The archetypes give you the vocabulary

Boris Cherny put language to something a lot of us were feeling. Looking at the Claude Code team, he saw five archetypes emerging as engineering, product, design and data science melt into one another. The Prototyper, who churns out ideas most of which never ship. The Builder, who turns an idea into production-grade product. The Sweeper, who simplifies and unships and optimises. The Grower, who iterates a shipped thing towards product-market fit. And the Maintainer, who keeps a mature system secure and fast as it scales. Not job titles. Modes of work, most people span two or three of them, and everyone has a preference on which mode they want to work in.

Recently, I have found it useful to lay the cost curve over those archetypes. Because the cost is not evenly distributed across them. It is barely distributed at all. It clusters at the two ends and almost disappears in the middle.

## The universal cost is people covering for missing process

Look at what the two expensive ends have in common and it is not the difficulty of the work. It is the number of people entitled to have an opinion on it. Those opinions are often divergent, and frequently they are things that could have been a codified set of guidelines, rules or standards.

This cohort of people is inherited. It gets copied from the last project, which copied it from the one before, and it grows every time something goes wrong, because the fix for anything going wrong is another pair of eyes. So the same cast turns up at the front of every project and at the end of every project, applying largely the same opinion to a different problem.

That is the loop. It runs regardless of how fast the middle got.

## Where it first shows up: the planning tax

Give an ambiguous problem to one capable person who knows how to drive the tools and within days they can have a prod ready application. Not a demo, not a clickable prototype held together with hope. A functioning product, with the edge cases considered, built by somebody who has been obsessing about the customer the entire time because they never had to democratise the thinking to other people.

That capability is real and it is available now. And the most common way organisations destroy it is forcing that person into traditional ways of working.

The planning session is often where it dies. Everybody has an opinion about what should be built, meanwhile your Prototyper/Builder is getting frustrated that they could have built the thing in the time we have been discussing it.

Everybody's opinion might be reasonable. Individually every constraint raised could be sensible, but collectively they pre-optimise a product that does not exist yet. You end up decomposing an ambiguous problem into small distributable tasks, which is a solution to the problem of having a large team, and you had a large team because you assumed you would need one.

The real cost here is that you converted an ambiguous problem, which is the ideal input for a Prototyper, into a pre-optimised, and likely wrong specification.

## The middle is cheap because the people in it removed themselves

This is the part everyone is writing about, and it is the part that is already solved. Between the first working version and the last twenty percent, an experienced person with AI tooling moves at a breakneck pace. There is no coordination tax here, because there is very little to coordinate. Small teams, high context bandwidth, tools that compress the mechanical work to nearly nothing.

This optimisation was not by chance. The people in this part of the process have been proactively trying to remove themselves from it for years. CI/CD, automated testing, and now fully agentic flows. We inspect these constantly, figuring out how to further remove ourselves as the human bottleneck. A good builder spends a meaningful chunk of their time writing down the things they would otherwise have to be present for. The standards. The context. How this system is supposed to behave. The things they always end up saying in review. This is the context that lets the work continue without them. They are codifying their own judgement so they can stop applying it by hand.

Nobody mandated that. It is just what going fast looks like once you take the constraint seriously, and you developed the muscle to fix it.

If your organisational redesign is aimed at this stage, you are optimising the cheapest part of the process. Assume the person already in that part knows what they are doing, and protect them from getting pulled into the other areas that slow it down.

## The eleventh hour tax

The software works, and the business finally has something to look at.

But, just before it is due to launch...

Legal gets involved. Security gets involved. Marketing has thoughts about the naming and, it turns out, about the onboarding flow. Procurement has a view on the third-party dependency. Brand has a view on the empty states. Each conversation surfaces a constraint that is entirely legitimate and entirely new, and each one lands on a system that has already made structural decisions in the opposite direction.

That last twenty percent is where the project goes to be slowly disassembled and put back together. Not because anyone is wrong. Because the constraints arrived after the thing that had to satisfy them.

The obvious response is that all of this should have been defined upfront. That is exactly the reflex that produced the planning tax.....

## Audit the cast, then keep auditing it

Stop redesigning the process and start auditing the cast. Walk the lifecycle and mark every point where a human is required to give input. For each one, ask a single question: is this judgement, or is this a rule with a person attached to it?

Most of it is the second thing. Legal, compliance, security, accessibility, brand, procurement. The overwhelming majority of what these functions do at planning or review time is apply a known rule to a specific case. Written down properly, codifying the input, removes the person from the loop.

What is left after that is the genuine judgement, and there is far less of it than the current invite list implies.

This is not a one-off exercise, and it is not a reorg. Every organisation already runs recurring ceremonies where the full cast assembles. Planning adds tickets and adds opinions. Retros add process and add another pair of eyes. Point them the other way. A modern planning meeting exists to identify who can be removed from the process: if someone is attending to contribute an opinion or a constraint that can be codified, codify it and remove them from the next cycle. A retro that does not remove a person or write down a rule was a status update.

The reason this does not happen on its own is that adding is free and removing is not. Putting someone into the process costs nothing visible, spread thin across everybody's calendar. Taking them out takes dedicated effort, and it takes everyone involved accepting that a person's value is not diminished by attending fewer meetings.

The middle of the process got fast because the people in it spend their time removing themselves. The two ends stay slow because the people in them spend their time inserting themselves. Nobody has to invent anything new here.

So stop asking where the bottleneck went. It is sloshing around the edges of the part you already fixed, and it will keep moving until you start taking people out faster than the loop puts them back.
