#pragma once
#include "terrain.hpp"
#include <functional>
#include <map>

namespace theater {
class World {
    using System=std::function<void(World&,double)>;
    std::map<std::string,System> systems;
    Json initial;
public:
    Terrain terrain;
    std::vector<Entity> entities;
    Json scenario, definitions, events=Json::array();
    double time=0;
    unsigned long tick=0, generation=0, sequence=0;
    bool running=false;
    int rate=1;
    World();
    void registerSystem(const std::string& name,System system) { systems[name]=std::move(system); }
    Entity makeEntity(const Json& spec) const;
    void load(const Json& config, bool reuseTerrain=false);
    void command(const Json& command);
    void step();
    Json snapshot();
    void event(const std::string& text);
};
void navigationSystem(World& world,double dt);
}
