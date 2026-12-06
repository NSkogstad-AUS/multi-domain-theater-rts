#pragma once
#include <nlohmann/json.hpp>
#include <cmath>
#include <string>
#include <vector>

namespace theater {
using Json = nlohmann::json;
struct Position {
    double east=0, north=0, altitude=0;
    static Position from(const Json& a) { return {a.at(0),a.at(1),a.at(2)}; }
    Json json() const { return {east,north,altitude}; }
};
struct Entity {
    std::string id, name, type, domain, team, status="patrolling";
    Position position;
    std::vector<Position> route;
    size_t waypoint=0;
    double heading=0, speed=0, cruiseSpeed=0, maxSpeed=0, acceleration=1;
    double turnRate=30, climbRate=5, fuel=100, endurance=36000, clearance=5;
    bool holding=false, loop=true;
    Json json() const;
};
inline double radians(double degrees) { return degrees*3.141592653589793/180; }
inline double degrees(double radians) { return radians*180/3.141592653589793; }
}
