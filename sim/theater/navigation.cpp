#include "world.hpp"
#include <algorithm>

namespace theater {
// All motion uses SI units. Rendering scale, symbols, and relief are independent.
void navigationSystem(World& world,double dt) {
    for(auto& e:world.entities) {
        if(e.holding || e.route.empty() || e.fuel<=0) {
            e.speed=0; e.status=e.fuel<=0?"fuel exhausted":"holding"; continue;
        }
        auto target=e.route[e.waypoint];
        const double dx=target.east-e.position.east, dn=target.north-e.position.north;
        const double distance=std::hypot(dx,dn);
        double arrivalAltitude=target.altitude;
        const double currentFloor=world.terrain.sample(e.position.east,e.position.north);
        if(e.domain=="ground") arrivalAltitude=currentFloor+1.5;
        else if(e.domain=="surface") arrivalAltitude=0;
        else if(e.domain=="air") arrivalAltitude=std::max(target.altitude,currentFloor+e.clearance);
        else {
            if(currentFloor+e.clearance>-5) {e.status="route blocked";e.speed=0;continue;}
            arrivalAltitude=std::clamp(target.altitude,currentFloor+e.clearance,-5.);
        }
        const bool horizontalArrival=distance<std::max(15.,e.speed*dt*2);
        const bool verticalArrival=std::abs(e.position.altitude-arrivalAltitude)<(e.domain=="air"?5.:.5);
        if(horizontalArrival && verticalArrival) {
            if(e.waypoint+1<e.route.size()) ++e.waypoint;
            else if(e.loop) e.waypoint=0;
            else { e.holding=true; e.status="route complete"; e.speed=0; continue; }
            target=e.route[e.waypoint];
        }
        const double wanted=degrees(std::atan2(target.east-e.position.east,target.north-e.position.north));
        const double delta=std::remainder(wanted-e.heading,360.);
        e.heading=std::fmod(e.heading+std::clamp(delta,-e.turnRate*dt,e.turnRate*dt)+360.,360.);
        const double targetSpeed=horizontalArrival&&!verticalArrival?0:std::min(e.cruiseSpeed,std::sqrt(2*e.acceleration*std::max(1.,distance)));
        e.speed+=std::clamp(targetSpeed-e.speed,-e.acceleration*dt,e.acceleration*dt);
        Position next=e.position;
        next.east+=std::sin(radians(e.heading))*e.speed*dt;
        next.north+=std::cos(radians(e.heading))*e.speed*dt;
        const double floor=world.terrain.sample(next.east,next.north);
        if(!world.terrain.contains(next.east,next.north)
            || (e.domain=="surface" && floor>-e.clearance)
            || (e.domain=="subsurface" && floor+e.clearance>-5)
            || (e.domain=="ground" && (floor<0 || world.terrain.isNoData(floor)))) {
            e.speed=0; e.status="route blocked"; continue;
        }
        if(e.domain=="ground") next.altitude=floor+1.5;
        else if(e.domain=="surface") next.altitude=0;
        else {
            double desired=target.altitude;
            if(e.domain=="air") desired=std::max(desired,floor+e.clearance);
            else desired=std::clamp(desired,floor+e.clearance,-5.);
            next.altitude+=std::clamp(desired-next.altitude,-e.climbRate*dt,e.climbRate*dt);
            if(e.domain=="air") next.altitude=std::max(next.altitude,floor+e.clearance);
            else next.altitude=std::max(next.altitude,floor+e.clearance);
        }
        e.position=next; e.status="patrolling";
        e.fuel=std::max(0.,e.fuel-100/e.endurance*dt);
    }
}
}
